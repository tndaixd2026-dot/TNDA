-- =====================================================================
-- 示範版專用（整個資料庫跑在瀏覽器裡）：記下哪幾列有變動、整份匯出／還原、套用別台裝置的變動。
-- 接在 schema.sql、score.sql、test-seed.sql 後面執行。正式站和本機版都不會用到。
-- =====================================================================

create schema if not exists demo;

-- 這一次打開網頁的裝置編號（0～4095），讓兩台裝置同時新增的 id 不會撞在一起
create table if not exists demo.self (id int primary key default 1 check (id = 1), dev int not null default 0);
insert into demo.self (id) values (1) on conflict (id) do nothing;

-- 要同步的資料表：主鍵欄位，和「每台裝置自己算」的欄位（不送出去，也不被蓋掉）
create table if not exists demo.tabs (t text primary key, keys text[] not null, skip text[] not null);
-- 還沒交給前端的變動（只記是哪一列；內容在讀的當下才取）
create table if not exists demo.outbox (id text primary key, t text not null, k jsonb not null);

-- 會自己長出新 id 的表（下單、資料、投影片）：id 改用「時間＋裝置」，跨裝置不重複、照時間排序，也不超過 JS 的安全整數
create sequence if not exists demo.id_seq;
create or replace function demo.next_id() returns bigint
language plpgsql volatile set search_path = '' as $$
declare
  v bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint * 4096 + (select s.dev from demo.self s where s.id = 1);
  n bigint := nextval('demo.id_seq');
begin
  if n >= v then return n; end if;
  perform setval('demo.id_seq', v);
  return v;
end
$$;

create or replace function demo.track() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_keys text[] := string_to_array(tg_argv[0], ',');
  v_skip text[] := string_to_array(tg_argv[1], ',');
  v_row jsonb;
  v_old jsonb;
  k jsonb;
begin
  if current_setting('demo.mute', true) = 'on' then return null; end if;
  if tg_op <> 'INSERT' then v_old := to_jsonb(old) - v_skip; end if;
  if tg_op <> 'DELETE' then v_row := to_jsonb(new) - v_skip; end if;
  if v_row is not distinct from v_old then return null; end if;
  foreach v_row in array array[v_old, v_row] loop
    if v_row is null then continue; end if;
    select jsonb_object_agg(u.c, v_row -> u.c) into k from unnest(v_keys) as u(c);
    insert into demo.outbox (id, t, k) values (tg_table_name || '-' || md5(k::text), tg_table_name, k) on conflict (id) do nothing;
  end loop;
  return null;
end
$$;

do $$
declare
  r record;
  v_skip text[];
begin
  for r in
    select c.relname::text as t,
           (select array_agg(a.attname::text order by x.o)
              from unnest(i.indkey::int2[]) with ordinality as x(n, o)
              join pg_attribute a on a.attrelid = c.oid and a.attnum = x.n) as keys
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    join pg_index i on i.indrelid = c.oid and i.indisprimary
    where n.nspname = 'lab' and c.relkind = 'r'
      -- 登入狀態、密碼鎖、走勢、改分紀錄每台裝置自己留；test_text 是固定的
      and c.relname not in ('session', 'admin_guard', 'history', 'score_log', 'test_text')
  loop
    v_skip := case r.t when 'config' then array['version'] when 'course' then array['dark_history_id'] else '{}'::text[] end;
    insert into demo.tabs (t, keys, skip) values (r.t, r.keys, v_skip)
    on conflict (t) do update set keys = excluded.keys, skip = excluded.skip;
    execute format('drop trigger if exists demo_track on lab.%I', r.t);
    execute format('create trigger demo_track after insert or update or delete on lab.%I for each row execute function demo.track(%L, %L)',
                   r.t, array_to_string(r.keys, ','), array_to_string(v_skip, ','));
    if r.keys = array['id'] and exists (
      select 1 from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
      where d.adrelid = format('lab.%I', r.t)::regclass and a.attname = 'id' and pg_get_expr(d.adbin, d.adrelid) like 'nextval%') then
      execute format('alter table lab.%I alter column id set default demo.next_id()', r.t);
    end if;
  end loop;
end
$$;

-- 指定幾列目前的內容；已經被刪掉的 r 是 null。refs = [{id, t, k}]
create or replace function demo.read_rows(refs jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  e jsonb;
  tb demo.tabs;
  r jsonb;
  res jsonb := '[]'::jsonb;
begin
  for e in select x from jsonb_array_elements(refs) x loop
    select * into tb from demo.tabs d where d.t = e ->> 't';
    if not found then continue; end if;
    r := null;
    execute format('select to_jsonb(x) - $2 from lab.%I x where %s', tb.t,
                   (select string_agg(format('x.%I::text = ($1 ->> %L)', u.c, u.c), ' and ') from unnest(tb.keys) as u(c)))
      into r using e -> 'k', tb.skip;
    res := res || jsonb_build_array(jsonb_build_object('id', e ->> 'id', 't', tb.t, 'k', e -> 'k', 'r', r));
  end loop;
  return res;
end
$$;

-- 取走目前累積的變動
create or replace function demo.drain() returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  refs jsonb;
begin
  with d as (delete from demo.outbox o where true returning o.id, o.t, o.k)
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 't', d.t, 'k', d.k)), '[]'::jsonb) into refs from d;
  return refs;
end
$$;

-- 套用別台裝置的變動（不觸發 trigger，所以不會再送回去）。
-- 走勢不跟著同步：金額有變就自己補一個點，盤況有變就補對應的記號
create or replace function demo.apply_rows(p_rows jsonb) returns void
language plpgsql volatile set search_path = '' as $$
declare
  e jsonb;
  tb demo.tabs;
  v_before jsonb;
  v_touched text[] := '{}';
  v_cols text[];
  v_from text;
  cs lab.course;
begin
  perform set_config('session_replication_role', 'replica', true);
  select jsonb_object_agg(co.course, co.phase) into v_before from lab.course co;
  for e in select x from jsonb_array_elements(p_rows) x loop
    -- 這一列剛好自己也改了、還沒送出去：留自己的（等一下會送出，別台會收到）
    if exists (select 1 from demo.outbox o where o.id = e ->> 'id') then continue; end if;
    select * into tb from demo.tabs d where d.t = e ->> 't';
    if not found or jsonb_typeof(e -> 'k') is distinct from 'object' then continue; end if;
    -- 帳號被刪：這台裝置上的登入也要失效（密碼不比對：每台裝置的假帳號加鹽不同，雜湊本來就不一樣）
    if tb.t = 'account' and jsonb_typeof(e -> 'r') is distinct from 'object' then
      delete from lab.session s where s.name_key = e -> 'k' ->> 'name_key';
    end if;
    if jsonb_typeof(e -> 'r') is distinct from 'object' then
      execute format('delete from lab.%I x where %s', tb.t,
                     (select string_agg(format('x.%I::text = ($1 ->> %L)', u.c, u.c), ' and ') from unnest(tb.keys) as u(c)))
        using e -> 'k';
    else
      select array_agg(a.attname::text order by a.attnum) into v_cols
      from pg_catalog.pg_attribute a
      where a.attrelid = format('lab.%I', tb.t)::regclass and a.attnum > 0 and not a.attisdropped
        and (e -> 'r') ? a.attname::text and not (a.attname::text = any (tb.skip));
      execute format('insert into lab.%1$I (%2$s) select %2$s from jsonb_populate_record(null::lab.%1$I, $1) on conflict (%3$s) do update set %4$s',
                     tb.t,
                     (select string_agg(format('%I', u.c), ', ') from unnest(v_cols) as u(c)),
                     (select string_agg(format('%I', u.c), ', ') from unnest(tb.keys) as u(c)),
                     (select string_agg(format('%1$I = excluded.%1$I', u.c), ', ') from unnest(v_cols) as u(c)))
        using e -> 'r';
    end if;
    if tb.t in ('alloc', 'lot', 'roster') then
      v_touched := v_touched || coalesce(e -> 'r' ->> 'course', e -> 'k' ->> 'course', '');
    end if;
  end loop;
  for cs in select * from lab.course co order by co.course loop
    v_from := v_before ->> cs.course;
    if cs.phase is distinct from v_from then
      if cs.phase = 'pending' then
        delete from lab.history h where h.course = cs.course;
      elsif v_from = 'closed' then
        delete from lab.history h where h.course = cs.course and h.mark = 'close';
        if cs.phase = 'open' then update lab.course co set dark_history_id = null where co.course = cs.course; end if;
      elsif cs.phase = 'open' then
        perform lab.record_point(cs.course, 'open');
      elsif cs.phase = 'dark' then
        perform lab.record_point(cs.course, 'dark');
        update lab.course co set dark_history_id = (select max(h.id) from lab.history h where h.course = cs.course) where co.course = cs.course;
      elsif cs.phase = 'closed' and cs.results is not null then
        perform lab.record_point(cs.course, 'close');
      end if;
    elsif cs.course = any (v_touched) and cs.phase in ('open', 'dark') then
      perform lab.record_point(cs.course, null);
    end if;
  end loop;
  perform lab.bump();
end
$$;

-- 整份匯出。p_local：存在這台裝置用（連登入狀態一起）；否則是給別台裝置的
create or replace function demo.dump(p_local boolean) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_t text;
  v_rows jsonb;
  res jsonb := '{}'::jsonb;
begin
  for v_t in
    select d.t from demo.tabs d
    union all select 'history'
    union all select 'score_log' where p_local
    union all select 'session' where p_local
  loop
    execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from lab.%I x', v_t) into v_rows;
    res := res || jsonb_build_object(v_t, v_rows);
  end loop;
  return res;
end
$$;

-- 整份還原：檔案裡有的表先清空再放回去
create or replace function demo.restore(p_data jsonb) returns void
language plpgsql volatile set search_path = '' as $$
declare
  v_t text;
  v_version bigint := (select cfg.version from lab.config cfg where cfg.id = 1);
begin
  perform set_config('session_replication_role', 'replica', true);
  for v_t in
    select d.t from demo.tabs d where p_data ? d.t
    union all select x.t from (values ('history'), ('score_log'), ('session')) as x(t) where p_data ? x.t
  loop
    execute format('truncate lab.%I', v_t);
    execute format('insert into lab.%1$I select * from jsonb_populate_recordset(null::lab.%1$I, $1)', v_t) using p_data -> v_t;
  end loop;
  delete from demo.outbox o where true;
  perform setval(pg_get_serial_sequence('lab.history', 'id'), greatest(1, (select max(h.id) from lab.history h)));
  perform setval(pg_get_serial_sequence('lab.score_log', 'id'), greatest(1, (select max(l.id) from lab.score_log l)));
  -- 版本一定要往前：前端靠它判斷要不要重抓
  update lab.config set version = greatest(version, v_version) + 1 where id = 1;
end
$$;
