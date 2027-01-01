-- 正式版（expo）的資料庫：照已經套好的測試版（lab）做一份結構一樣、沒有資料的，名字換成 expo。
-- 結果和執行 scripts/final-sql.mjs 印出來的 SQL 一樣（tests/final.test.ts 會比對），只是短很多，適合貼進 SQL 編輯器。
-- 只讀 lab，不會改它；已經有 expo 就停下來，不會蓋掉。之後改了資料庫函式，兩邊都要套。
do $clone$
declare
  r record;
  w constant text := '(?<![A-Za-z0-9_])lab(?![A-Za-z0-9])'; -- 和 scripts/final-names.mjs 同一條規則
begin
  if to_regnamespace('expo') is not null then raise exception '已經有正式版的資料庫了'; end if;
  perform set_config('check_function_bodies', 'off', true);
  create schema expo;
  revoke all on schema expo from public;

  for r in select c.relname as t from pg_class c where c.relnamespace = 'lab'::regnamespace and c.relkind = 'r' and c.relname !~ '^test_' order by 1 loop
    execute format('create table expo.%I (like lab.%I including all)', r.t, r.t);
    execute format('alter table expo.%I enable row level security', r.t);
  end loop;
  -- 流水號：各用各的
  for r in select c.relname as t, a.attname as col, format('%s_%s_seq', c.relname, a.attname) as s
           from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum join pg_class c on c.oid = a.attrelid
           where c.relnamespace = 'lab'::regnamespace and c.relname !~ '^test_' and pg_get_expr(d.adbin, d.adrelid) like 'nextval(%' loop
    execute format('create sequence expo.%I owned by expo.%I.%I', r.s, r.t, r.col);
    execute format('alter table expo.%I alter column %I set default nextval(%L::regclass)', r.t, r.col, format('expo.%I', r.s));
  end loop;

  for r in select pg_get_functiondef(p.oid) as def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where (n.nspname = 'lab' or (n.nspname = 'public' and starts_with(p.proname, 'lab_')))
             and p.proname !~ '^(lab_admin_)?test_' loop
    execute regexp_replace(r.def, w, 'expo', 'g');
  end loop;
  for r in select pg_get_triggerdef(g.oid) as def from pg_trigger g join pg_class c on c.oid = g.tgrelid
           where c.relnamespace = 'lab'::regnamespace and c.relname !~ '^test_' and not g.tgisinternal loop
    execute regexp_replace(r.def, w, 'expo', 'g');
  end loop;

  -- 網頁（anon）只能呼叫測試版也開放的那些函式
  for r in select p.oid::regprocedure::text as fn, has_function_privilege('anon', o.oid, 'execute') as web
           from pg_proc p join pg_proc o on o.proname = regexp_replace(p.proname, '^expo_', 'lab_') and o.pronamespace = p.pronamespace
                                         and o.proargtypes = p.proargtypes
           where p.pronamespace = 'public'::regnamespace and starts_with(p.proname, 'expo_') loop
    execute format('revoke all on function %s from public, anon, authenticated', r.fn);
    if r.web then execute format('grant execute on function %s to anon, authenticated', r.fn); end if;
  end loop;
end
$clone$;

revoke all on all tables in schema expo from public;
revoke all on all functions in schema expo from public;

insert into expo.config (id) values (1);
insert into expo.course (course) values ('wed'), ('thu');
insert into expo.music (id) values (1);
insert into expo.event (id, wed_start, thu_start, peer_open_at, peer_close_at)
values (1, '2027-01-14 13:05+08', '2027-01-14 15:00+08', '2027-01-08 00:00+08', '2027-01-13 00:00+08');
insert into expo.slide (pos, kind, title, subtitle, body)
values (1, 'title', '業師總結', '一場體驗如何發生 × VSAI 互動機台原型實戰', ''), (2, 'recap', '數字回顧', '', ''), (3, 'text', '謝謝大家', 'TNDA · Next D', '');
notify pgrst, 'reload schema';
