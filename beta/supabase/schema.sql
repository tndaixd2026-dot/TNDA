-- =====================================================================
-- 期末提報「PitchMarket」— 資料庫（Supabase Postgres；本機備援版用 PGlite 跑同一份）
--
-- 所有規則都在這裡驗證與結算。網頁只能呼叫 public.lab_* 這幾個 RPC 函式
-- （SECURITY DEFINER），資料表放在不對外公開的 lab schema。
-- 這個檔案可以重複執行（會更新函式、保留資料）。
--
-- 同時操作時鎖的順序固定是：場次（course，thu → wed）→ 時間（event）→ 帳號（account）→ 其他 → 設定（config，bump()）。
-- 反過來鎖會互相卡死；要改函式時照這個順序。tests/postgres.test.ts 會讓大家同時亂按來檢查。
--
-- 第一次設定管理員密碼：select lab.set_admin_password('你的密碼');
-- =====================================================================

create schema if not exists lab;
revoke all on schema lab from public;

-- ---------- 資料表 ----------

create table if not exists lab.config (
  id int primary key default 1 check (id = 1),
  admin_hash text,
  active text not null default 'wed' check (active in ('wed', 'thu')),
  dark_ms int not null default 300000 check (dark_ms > 0),
  -- 任何公開狀態變動都會 +1；前端用它判斷要不要重抓
  version bigint not null default 1
);
insert into lab.config (id) values (1) on conflict (id) do nothing;

create table if not exists lab.roster (
  course text not null check (course in ('wed', 'thu')),
  name_key text not null,
  name text not null,
  grp text not null,
  primary key (course, name_key)
);

create table if not exists lab.course (
  course text primary key check (course in ('wed', 'thu')),
  phase text not null default 'pending' check (phase in ('pending', 'open', 'dark', 'closed')),
  opened_at timestamptz,
  dark_at timestamptz,
  dark_ends_at timestamptz,
  closed_at timestamptz,
  -- 暗盤開始時最後一個走勢點的 id；暗盤期間只公開 id <= 這個值的點
  dark_history_id bigint,
  -- 取消封盤時用來還原
  closed_from text,
  dark_left_ms bigint,
  -- 封盤時凍結的完整結算（含姓名，只給管理員）
  results jsonb
);
insert into lab.course (course) values ('wed'), ('thu') on conflict (course) do nothing;

create table if not exists lab.alloc (
  course text not null,
  name_key text not null,
  grp text not null,
  amount bigint not null check (amount > 0),
  primary key (course, name_key, grp)
);

-- 這一場有登入過的人，業師、老師、助理、來賓也記（沒登入過的學生封盤時不倒扣）
create table if not exists lab.presence (
  course text not null,
  name_key text not null,
  at timestamptz not null default now(),
  primary key (course, name_key)
);
-- 大螢幕下面那排小人物的號碼：先登入的在前面。大螢幕只拿得到號碼和大頭，拿不到名字（見 lab_crowd）
alter table lab.presence add column if not exists seat bigserial;

create table if not exists lab.history (
  id bigserial primary key,
  course text not null,
  t timestamptz not null,
  totals jsonb not null,
  mark text
);
create index if not exists history_course_id on lab.history (course, id);

-- 帳號：學生（名單匯入時自動建立，密碼 = 生日後四碼）；業師、老師（學校老師、教授）、助理、來賓由助教先建好，
-- 名字和隨機 4 碼數字印在名牌背面。來賓的名字是投資界名人的暱稱，一張名牌一個帳號，不能換名字重複投資
-- 業師、老師、助理、來賓兩場都能投、每場各 100 萬；投資算進各組總額，但不倒扣、不參加股神獎
create table if not exists lab.account (
  name_key text primary key,
  name text not null,
  role text not null default 'student' check (role in ('student', 'mentor', 'teacher', 'staff', 'guest', 'admin')),
  salt text,
  pw_hash text,
  -- 連續輸錯的次數，不分從哪裡連進來（見 lab_login）
  fails int not null default 0,
  locked_until timestamptz
);
-- 最後一次登入成功（後台的「登入過」；重設密碼就歸零）
alter table lab.account add column if not exists login_at timestamptz;
-- 名牌背面印的密碼（隨機 4 碼數字）：後台要能查、能印，所以業師、老師、助理、來賓存一份原文。
-- 學生的密碼是生日、後台帳號的密碼能進後台：只存雜湊，這裡永遠是空的
alter table lab.account add column if not exists pin text;
-- 每個來源 IP 各自輸錯的次數和鎖到什麼時候：{"1.2.3.4": {"n": 5, "until": "2027-…"}}。別人亂猜只會鎖住他自己那邊，本人從別的網路還能登入
alter table lab.account add column if not exists tries jsonb not null default '{}'::jsonb;
-- 負責把得獎卡片放進信封的助理：封盤後在自己的手機上看得到得獎組，其他後台資料都看不到（後台「名牌帳號」開關）
alter table lab.account add column if not exists keeper boolean not null default false;
-- 名牌背面印著密碼，別人看得到：只有第一支打開「得獎信封」的手機看得到得獎組（記那次登入的憑證雜湊）。那支手機登出就空出來
alter table lab.account add column if not exists keeper_session text;
-- admin＝助教後台的帳號：在同一個登入頁登入，進後台；不能投資、評分，也不印名牌。只能用 lab.set_admin_account 建立（見下面）。
-- 舊資料庫的身分比較少
alter table lab.account drop constraint if exists account_role_check;
alter table lab.account add constraint account_role_check check (role in ('student', 'mentor', 'teacher', 'staff', 'guest', 'admin'));
-- 後台裡的整頁內容（現在只有「3D 預演」）：裡面有學生姓名和各組簡報，不能放進公開的 Git，所以存在這裡，只有後台密碼看得到
create table if not exists lab.site_page (
  id text primary key check (id in ('rehearsal', 'tv', 'public')),
  html text not null,
  updated_at timestamptz not null default now()
);
-- 名牌上的像素大頭（52×52 的 PNG，寫成 data URL，一張 1～3 KB）：對應真人的名字，不能放進公開的 Git，所以只存在這裡。
-- 用 scripts/upload-faces.mjs 放上來；沒有的人網頁顯示破殼小雞
create table if not exists lab.face (
  name_key text primary key,
  face text not null,
  updated_at timestamptz not null default now()
);
-- 登入後發給手機的憑證（存在手機的 localStorage）。資料庫只存 SHA-256：就算資料外流也不能拿來登入
create table if not exists lab.session (
  token_hash text primary key,
  name_key text not null,
  created_at timestamptz not null default now()
);
create index if not exists session_key on lab.session (name_key);
-- 舊版直接存憑證：換成雜湊，已經登入的人不用重新登入
do $$
begin
  if exists (select 1 from pg_attribute a where a.attrelid = 'lab.session'::regclass and a.attname = 'token' and not a.attisdropped) then
    update lab.session set token = encode(sha256(convert_to(token, 'UTF8')), 'hex') where true;
    alter table lab.session rename column token to token_hash;
  end if;
end
$$;

-- 各組作品：封面照片（JPEG data URL，管理員頁上傳時先縮小）與題目 slogan
create table if not exists lab.group_info (
  course text not null check (course in ('wed', 'thu')),
  grp text not null,
  slogan text not null default '',
  cover text,
  cover_ver int not null default 0,
  primary key (course, grp)
);

-- 業師總結的投影片（由管理員一頁一頁切換）
create table if not exists lab.slide (
  id bigserial primary key,
  pos int not null default 0,
  kind text not null default 'text' check (kind in ('title', 'text', 'recap')),
  title text not null default '',
  subtitle text not null default '',
  body text not null default '',
  image text,
  image_ver int not null default 0
);

-- 大螢幕舞台：market（盤況）→ awards（頒獎，一步一步揭曉）→ summary（業師總結投影片）
alter table lab.config add column if not exists stage_mode text not null default 'market';
alter table lab.config add column if not exists stage_step int not null default 0;
-- 封盤後結果先不公開，頒獎揭曉該場第一名時才公開（大螢幕、學生手機）
alter table lab.course add column if not exists revealed boolean not null default false;

-- 沒有單一組上限（可以 all in 100 萬）；舊版的 50 萬上限拿掉
alter table lab.alloc drop constraint if exists alloc_amount_check;
alter table lab.alloc add constraint alloc_amount_check check (amount > 0 and amount <= 1000000);

-- 報告時段：管理員在某組上台時按「開始報告」→ 簡報 3 分 ×1.4、演示 7 分 ×1.2、講評 6 分 ×1.1，之後 ×1
alter table lab.course add column if not exists presenting text;
alter table lab.course add column if not exists presenting_at timestamptz;
-- 各組最近一次開始報告的時間（組別 → 毫秒），管理員頁顯示「已報告」
alter table lab.course add column if not exists presented jsonb not null default '{}'::jsonb;

-- TNDA 天使投資獎（業師評分的組別獎）：管理員選得獎組別；頒獎走到這一步才公開
alter table lab.course add column if not exists angel jsonb not null default '[]'::jsonb;
alter table lab.course add column if not exists angel_revealed boolean not null default false;
-- 股神獎比一飛沖天獎晚公布：頒到那一步之前，手機和大螢幕都查不到股神是誰、自己第幾名
alter table lab.course add column if not exists god_revealed boolean;
update lab.course set god_revealed = revealed where god_revealed is null;
alter table lab.course alter column god_revealed set default false, alter column god_revealed set not null;
-- 得獎信封：助教把卡片放進去時，記下當時的得獎組（獎項 → 名單）。之後得獎組變了，後台才看得出要重放
alter table lab.course add column if not exists envelopes jsonb not null default '{}'::jsonb;

-- 發表順序（1/7 抽籤結果）：組別陣列。當天「下一組上台」照這個順序；沒設定的組依組號排在後面
alter table lab.course add column if not exists present_order jsonb not null default '[]'::jsonb;

-- 每一筆投資（由 alloc 的觸發器維護，加總永遠等於 alloc.amount）：
-- 下單當下決定時段加權；撤回時先扣最晚的
create table if not exists lab.lot (
  id bigserial primary key,
  course text not null,
  name_key text not null,
  grp text not null,
  amount bigint not null check (amount > 0),
  weight numeric(3, 1) not null default 1,
  -- 從該組開始報告到下單的毫秒數（同分比快慢用；報告時段以外 = 16 分鐘）
  delay_ms bigint not null default 960000,
  at timestamptz not null default now()
);
create index if not exists lot_owner on lab.lot (course, name_key, grp, id);

alter table lab.config enable row level security;
alter table lab.roster enable row level security;
alter table lab.course enable row level security;
alter table lab.alloc enable row level security;
alter table lab.presence enable row level security;
alter table lab.history enable row level security;
alter table lab.account enable row level security;
alter table lab.session enable row level security;
-- tv＝中場休息投到電視的 3D 場景：真名已經換成代號，大螢幕不用登入就拿得到（見 lab_tv_page）
-- public＝登入頁的「現場模擬圖」：不用登入就能看，移到頭上才出現名字，沒有各組簡報（見 lab_preview_page）
alter table lab.site_page drop constraint if exists site_page_id_check;
alter table lab.site_page add constraint site_page_id_check check (id in ('rehearsal', 'tv', 'public'));
alter table lab.site_page enable row level security;
alter table lab.face enable row level security;
alter table lab.group_info enable row level security;
alter table lab.slide enable row level security;
alter table lab.lot enable row level security;

-- ---------- 小工具 ----------

create or replace function lab.ms(ts timestamptz) returns bigint
language sql immutable set search_path = '' as $$
  select (extract(epoch from ts) * 1000)::bigint
$$;

-- 去掉前後空白與零寬字元、全形半形統一（與 shared/roster.ts 的 normalizeName 相同）
create or replace function lab.norm_name(s text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(
           regexp_replace(
             regexp_replace(normalize(coalesce(s, ''), NFKC), '[​-‍﻿]', '', 'g'),
             '^\s+|\s+$', '', 'g'),
           '\s+', ' ', 'g')
$$;

create or replace function lab.name_key(s text) returns text
language sql immutable set search_path = '' as $$
  select lower(lab.norm_name(s))
$$;

create or replace function lab.course_label(c text) returns text
language sql immutable set search_path = '' as $$
  select case c when 'wed' then 'VSAI（週三）' else '跨域（週四）' end
$$;

create or replace function lab.err(code text, message text) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('error', code, 'message', message)
$$;

create or replace function lab.cn_digit(ch text) returns int
language sql immutable set search_path = '' as $$
  select case ch
    when '零' then 0 when '〇' then 0 when '一' then 1 when '二' then 2 when '兩' then 2
    when '三' then 3 when '四' then 4 when '五' then 5 when '六' then 6 when '七' then 7
    when '八' then 8 when '九' then 9 else null end
$$;

create or replace function lab.cn_num(s text) returns int
language plpgsql immutable set search_path = '' as $$
declare
  m text[];
  ch text;
  d int;
  res int := 0;
begin
  if s = '十' then return 10; end if;
  m := regexp_match(s, '^([一二兩三四五六七八九])?十([一二三四五六七八九])?$');
  if m is not null then
    return coalesce(lab.cn_digit(m[1]), 1) * 10 + coalesce(lab.cn_digit(m[2]), 0);
  end if;
  foreach ch in array regexp_split_to_array(s, '') loop
    d := lab.cn_digit(ch);
    if d is null then return null; end if;
    res := res * 10 + d;
  end loop;
  return res;
end
$$;

-- 「第3組」「第三組」「3」→ 3（與 shared/roster.ts 的 groupNumber 相同）
create or replace function lab.group_num(label text) returns int
language plpgsql immutable set search_path = '' as $$
declare
  s text := btrim(normalize(coalesce(label, ''), NFKC));
  m text[];
begin
  m := regexp_match(s, '^第?\s*([0-9]+|[零〇一二兩三四五六七八九十]+)\s*組');
  if m is null then
    m := regexp_match(s, '^(?:group|g)?\s*([0-9]+)\y', 'i');
  end if;
  if m is null then return null; end if;
  if m[1] ~ '^[0-9]+$' then return m[1]::int; end if;
  return lab.cn_num(m[1]);
end
$$;

-- 某堂課的組別（依組號排序）
-- 大螢幕、手機每隔一兩秒就會用到的小函式都寫成 plpgsql：同一條連線會記住執行計畫，SQL 函式每次查詢都要重新規劃（慢好幾倍）
create or replace function lab.groups(c text) returns text[]
language plpgsql stable set search_path = '' as $$
begin
  return (
    select coalesce(array_agg(g.grp order by lab.group_num(g.grp) nulls last, g.grp collate "C"), '{}')
    from (select distinct r.grp from lab.roster r where r.course = c) g
  );
end
$$;

-- 實際的發表順序：設定過的組（還在名單上的）照設定排，其餘依組號接在後面
create or replace function lab.present_order(c text) returns text[]
language plpgsql stable set search_path = '' as $$
begin
  return (
    with g as (select u.grp, u.ord from unnest(lab.groups(c)) with ordinality as u(grp, ord)),
         o as (select e.grp, min(e.ord) as ord from lab.course co,
                 jsonb_array_elements_text(co.present_order) with ordinality as e(grp, ord) where co.course = c group by e.grp)
    select coalesce(array_agg(g.grp order by (o.ord is null), o.ord, g.ord), '{}')
    from g left join o on o.grp = g.grp
  );
end
$$;

create or replace function lab.bump() returns void
language sql volatile set search_path = '' as $$
  update lab.config set version = version + 1 where id = 1
$$;

-- 管理員密碼連續錯 10 次（同一個來源 IP）鎖 1 分鐘，防止猜密碼
create table if not exists lab.admin_guard (
  ip text primary key,
  fails int not null default 0,
  locked_until timestamptz
);
alter table lab.admin_guard enable row level security;

-- 呼叫者的 IP。cf-connecting-ip 由 Supabase 前面的 Cloudflare 填；沒有就用 x-forwarded-for 的最後一段
-- （前面幾段是呼叫的人自己可以亂填的）；都沒有就共用一個 '-'
create or replace function lab.client_ip() returns text
language sql stable set search_path = '' as $$
  select coalesce(nullif(btrim(h.j ->> 'cf-connecting-ip'), ''),
                  nullif(btrim(regexp_replace(h.j ->> 'x-forwarded-for', '^.*,', '')), ''), '-')
  from (select coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json as j) h
$$;

create or replace function lab.admin_locked() returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from lab.admin_guard ag where ag.ip = lab.client_ip() and ag.locked_until > now())
$$;

-- pw 可以是備用密碼，也可以是後台帳號登入後拿到的憑證（lab_login，64 個十六進位字）。
-- 憑證和 12 個字以上的備用密碼猜不到，所以不受「同一個 IP 錯太多次」的限制：現場大家共用一個 IP，別人亂猜時，助教不會被擋在外面。
-- 比較短的備用密碼照鎖
create or replace function lab.check_admin(pw text) returns boolean
language plpgsql volatile set search_path = '' as $$
declare
  v_ip text := lab.client_ip();
  v_fails int;
  v_ok boolean;
begin
  select cfg.admin_hash is not null
         and cfg.admin_hash = encode(sha256(convert_to(lab.norm_name(pw), 'UTF8')), 'hex')
    into v_ok from lab.config cfg where cfg.id = 1;
  v_ok := coalesce(v_ok, false);
  if pw ~ '^[0-9a-f]{64}$' then return v_ok or lab.role_of(lab.session_key(pw)) = 'admin'; end if;
  if v_ok and length(lab.norm_name(pw)) >= 12 then return true; end if;
  select ag.fails into v_fails from lab.admin_guard ag where ag.ip = v_ip;
  if lab.admin_locked() then return false; end if;
  if v_ok then
    if v_fails is not null then delete from lab.admin_guard ag where ag.ip = v_ip; end if;
  else
    insert into lab.admin_guard as ag (ip, fails) values (v_ip, 1)
    on conflict (ip) do update
      set fails = case when ag.fails + 1 >= 10 then 0 else ag.fails + 1 end,
          locked_until = case when ag.fails + 1 >= 10 then now() + interval '1 minute' end;
  end if;
  return v_ok;
end
$$;

-- 管理員驗證失敗時回傳的錯誤（鎖住中另外說明）
create or replace function lab.admin_denied() returns jsonb
language sql stable set search_path = '' as $$
  select case when lab.admin_locked() then lab.err('locked', '密碼錯太多次，1 分鐘後再試')
              else lab.err('unauthorized', '密碼不對，再試一次') end
$$;

-- 設定管理員密碼（只能從 SQL Editor／管理工具執行，不對外公開）
create or replace function lab.set_admin_password(pw text) returns void
language sql volatile set search_path = '' as $$
  update lab.config
     set admin_hash = encode(sha256(convert_to(lab.norm_name(pw), 'UTF8')), 'hex')
   where id = 1
$$;

-- 後台帳號：名字＋密碼在登入頁登入就進後台。只能從 SQL Editor／管理工具執行：後台裡不能新增、改成或刪除這種帳號。
-- 名字已經是學生或其他身分的人就不建，免得把他的投資、評分變成後台帳號的
create or replace function lab.set_admin_account(p_name text, pw text) returns void
language plpgsql volatile set search_path = '' as $$
declare
  v_key text := lab.name_key(p_name);
begin
  if v_key = '' or length(coalesce(lab.norm_name(pw), '')) < 4 then raise exception '名字是空的，或密碼不到 4 個字'; end if;
  if exists (select 1 from lab.roster r where r.name_key = v_key)
     or exists (select 1 from lab.account a where a.name_key = v_key and a.role <> 'admin') then
    raise exception '這個名字已經有其他身分的帳號';
  end if;
  insert into lab.account (name_key, name, role) values (v_key, lab.norm_name(p_name), 'admin')
  on conflict (name_key) do update set name = excluded.name;
  perform lab.set_password(v_key, pw);
end
$$;

-- 帳號密碼：每個帳號自己的 salt；密碼前後空白、全形半形、英文大小寫不影響
create or replace function lab.pw_hash(salt text, pw text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(salt || ':' || upper(lab.norm_name(pw)), 'UTF8')), 'hex')
$$;

create or replace function lab.set_password(k text, pw text) returns void
language plpgsql volatile set search_path = '' as $$
declare
  v_salt text := replace(gen_random_uuid()::text, '-', '');
begin
  update lab.account
     set salt = v_salt, pw_hash = lab.pw_hash(v_salt, pw), fails = 0, locked_until = null, tries = '{}'::jsonb, login_at = null,
         pin = case when role not in ('student', 'admin') then lab.norm_name(pw) end
   where name_key = k;
  delete from lab.session s where s.name_key = k;
end
$$;

-- 登入鎖到什麼時候（沒鎖是空的）。p_ip 是空的＝任何一個來源被鎖都算，給後台看誰需要解鎖
create or replace function lab.login_locked_until(a lab.account, p_ip text default null) returns timestamptz
language sql stable set search_path = '' as $$
  select max(u.t) from (
    select a.locked_until as t
    union all
    select (e.value ->> 'until')::timestamptz from jsonb_each(a.tries) e where p_ip is null or e.key = p_ip) u
  where u.t > now()
$$;

create or replace function lab.role_label(r text) returns text
language sql immutable set search_path = '' as $$
  select case r when 'student' then '學生' when 'mentor' then '業師' when 'teacher' then '老師' when 'staff' then '助理' when 'admin' then '後台' else '來賓' end
$$;

-- 名單上的學生都要有帳號（還沒設密碼的不能登入）
-- 名單優先：先建成業師、來賓等身分的人後來出現在學生名單上 → 改成學生（不然能投自己組、也不會被倒扣）。
-- 原本的 4 碼可能已經給了別人：變成學生時清掉密碼和登入，等助教設定生日密碼（後台看得到誰還沒有密碼）
create or replace function lab.ensure_student_accounts() returns void
language plpgsql volatile set search_path = '' as $$
declare
  v_keys text[];
begin
  with up as (
    insert into lab.account (name_key, name, role)
    select distinct on (r.name_key) r.name_key, r.name, 'student' from lab.roster r
    on conflict (name_key) do update
      set role = 'student', name = excluded.name, keeper = false, salt = null, pw_hash = null, pin = null, fails = 0, locked_until = null, tries = '{}'::jsonb, login_at = null
      where lab.account.role <> 'student'
    returning name_key)
  select array_agg(up.name_key) into v_keys from up;
  -- 分成另一句：剛好同時登入的也刪得到
  delete from lab.session s where s.name_key = any (v_keys);
end
$$;

create or replace function lab.token_hash(p_token text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
$$;

-- 憑證是誰的；登入 60 天後失效，後台帳號 12 小時（一個活動日）
create or replace function lab.session_key(p_token text) returns text
language plpgsql stable set search_path = '' as $$
begin
  if length(coalesce(p_token, '')) not between 32 and 100 then return null; end if;
  return (select s.name_key from lab.session s left join lab.account a on a.name_key = s.name_key
          where s.token_hash = lab.token_hash(p_token)
            and s.created_at > now() - case when a.role = 'admin' then interval '12 hours' else interval '60 days' end);
end
$$;

create or replace function lab.role_of(k text) returns text
language sql stable set search_path = '' as $$
  select coalesce((select a.role from lab.account a where a.name_key = k), 'student')
$$;

-- ---------- 報告時段加權 ----------

-- 開始報告後經過 elapsed 毫秒的加權（與 shared/rules.ts 的 PRESENT_STAGES 相同）
create or replace function lab.stage_weight(elapsed bigint) returns numeric
language sql immutable set search_path = '' as $$
  select case when elapsed is null or elapsed < 0 then 1.0
              when elapsed < 180000 then 1.4
              when elapsed < 600000 then 1.2
              when elapsed < 960000 then 1.1
              else 1.0 end
$$;

-- 某組現在是不是正在報告；是的話回傳開始報告後經過的毫秒數，否則 null
create or replace function lab.present_elapsed(c text, g text) returns bigint
language sql stable set search_path = '' as $$
  select lab.ms(now()) - lab.ms(cs.presenting_at)
  from lab.course cs
  where cs.course = c and cs.presenting = g and cs.presenting_at is not null
$$;

-- alloc 變動時維護 lot：增加的部分記一筆（當下加權）；減少時先扣最晚的；刪除就全部清掉
create or replace function lab.sync_lots() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_old bigint := 0;
  v_new bigint := 0;
  v_course text;
  v_key text;
  v_grp text;
  v_elapsed bigint;
  v_cut bigint;
  l record;
begin
  -- 改組名、學生改名（score.sql）時整筆搬過去，lot 自己處理：加權不變
  if current_setting('lab.moving', true) = 'on' then return null; end if;
  if tg_op in ('UPDATE', 'DELETE') then v_old := old.amount; end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_new := new.amount; v_course := new.course; v_key := new.name_key; v_grp := new.grp;
  else
    v_course := old.course; v_key := old.name_key; v_grp := old.grp;
  end if;
  if tg_op = 'UPDATE' and (old.course, old.name_key, old.grp) is distinct from (new.course, new.name_key, new.grp) then
    delete from lab.lot lt where lt.course = old.course and lt.name_key = old.name_key and lt.grp = old.grp;
    v_old := 0;
  end if;
  if v_new > v_old then
    -- 不分身份（學生、業師、老師、來賓）都吃時段加權（2026-12-08 調整）
    v_elapsed := lab.present_elapsed(v_course, v_grp);
    insert into lab.lot (course, name_key, grp, amount, weight, delay_ms)
    values (v_course, v_key, v_grp, v_new - v_old, lab.stage_weight(v_elapsed),
            case when v_elapsed is null or v_elapsed < 0 then 960000 else least(v_elapsed, 960000) end);
  elsif v_new < v_old then
    v_cut := v_old - v_new;
    for l in select lt.id, lt.amount from lab.lot lt
              where lt.course = v_course and lt.name_key = v_key and lt.grp = v_grp
              order by lt.id desc loop
      exit when v_cut <= 0;
      if l.amount <= v_cut then
        delete from lab.lot lt where lt.id = l.id;
        v_cut := v_cut - l.amount;
      else
        update lab.lot set amount = amount - v_cut where id = l.id;
        v_cut := 0;
      end if;
    end loop;
  end if;
  return null;
end
$$;

drop trigger if exists alloc_lots on lab.alloc;
create trigger alloc_lots after insert or update or delete on lab.alloc
  for each row execute function lab.sync_lots();

-- 舊資料（加權功能上線前的投資）補成 ×1 的一筆
insert into lab.lot (course, name_key, grp, amount)
select a.course, a.name_key, a.grp, a.amount from lab.alloc a
where not exists (select 1 from lab.lot lt where lt.course = a.course and lt.name_key = a.name_key and lt.grp = a.grp);

-- ---------- 狀態計算 ----------

-- 目前各組獲得的投資總額（每筆 × 時段加權，不含倒扣）
create or replace function lab.totals(c text) returns jsonb
language plpgsql stable set search_path = '' as $$
begin
  return (
    select coalesce(jsonb_object_agg(u.grp, coalesce(t.total, 0)), '{}'::jsonb)
    from unnest(lab.groups(c)) as u(grp)
    left join (
      select lt.grp, sum(lt.amount * lt.weight) as total from lab.lot lt where lt.course = c group by lt.grp
    ) t on t.grp = u.grp
  );
end
$$;

-- 這一場有沒有登入過（有投資也算）
create or replace function lab.is_present(c text, k text) returns boolean
language plpgsql stable set search_path = '' as $$
begin
  return (
    select exists (select 1 from lab.presence p where p.course = c and p.name_key = k)
        or exists (select 1 from lab.alloc a where a.course = c and a.name_key = k)
  );
end
$$;

create or replace function lab.mark_present(c text, k text) returns void
language plpgsql volatile set search_path = '' as $$
begin
  if exists (select 1 from lab.presence p where p.course = c and p.name_key = k) then return; end if;
  -- 學生只算有修的那一場；業師、老師、助理、來賓兩場都算；後台帳號不能投資，不算
  if not exists (select 1 from lab.roster r where r.course = c and r.name_key = k)
     and not exists (select 1 from lab.account a where a.name_key = k and a.role not in ('student', 'admin')) then return; end if;
  -- 還沒開盤、離第一組上台還有 3 小時以上：只是先上來填互評，不算到場（不然當天沒來也會被倒扣）
  if exists (select 1 from lab.course co where co.course = c and co.phase = 'pending')
     and exists (select 1 from lab.event e where e.id = 1
                 and now() < case c when 'wed' then e.wed_start else e.thu_start end - interval '3 hours') then
    return;
  end if;
  insert into lab.presence (course, name_key) values (c, k) on conflict do nothing;
  if found then perform lab.bump(); end if;
end
$$;

/*
  封盤結算（與 shared/rules.ts 的 computeResults 相同，測試會逐一比對）：
  - 每一筆投資（lab.lot）在下單當下決定時段加權 ×1.4／×1.2／×1.1／×1
  - 各組最終金額 = Σ（每筆金額 × 加權）− 自己組員沒花完的錢（只倒扣這一場有登入過的人）
  - 依最終金額排名（同分同名次、下一名順延）→ 倍率 ×3、×2、×1.5、其餘 ×1；最高的組即使為負數也得獎
  - 個人報酬 = Σ（每筆金額 × 加權 × 該組倍率），未花完的錢不計入；個人名次只算有投資的人
  - 報酬同分時比下注快慢（delay_ms 依金額加權平均，四捨五入到毫秒，小者在前）；仍相同才並列
  - 業師、老師、助理、來賓（account.role <> 'student'）：投資算進各組總額；不倒扣、不參加股神獎與個人名次（另列在 others）
*/
create or replace function lab.compute_results(c text) returns jsonb
language sql stable set search_path = '' as $$
  with g as (
    select u.grp, u.ord from unnest(lab.groups(c)) with ordinality as u(grp, ord)
  ),
  m as (
    select r.name_key, r.name, r.grp as own, true as student from lab.roster r where r.course = c
    union all
    select ac.name_key, ac.name, null, false from lab.account ac
    where ac.role <> 'student' and not exists (select 1 from lab.roster r where r.course = c and r.name_key = ac.name_key)
  ),
  va as (
    select lt.name_key, lt.grp, lt.amount, lt.weight, lt.delay_ms
    from lab.lot lt
    join m on m.name_key = lt.name_key
    join g on g.grp = lt.grp
    where lt.course = c and (m.own is null or lt.grp <> m.own)
  ),
  inv as (
    select m.name_key, m.name, m.own, m.student,
           coalesce((select sum(va.amount) from va where va.name_key = m.name_key), 0) as invested
    from m
  ),
  ded as (
    select inv.own as grp, inv.name, 1000000 - inv.invested as unspent
    from inv
    where inv.student and inv.invested < 1000000
      and (inv.invested > 0
           or exists (select 1 from lab.presence p where p.course = c and p.name_key = inv.name_key))
  ),
  gr0 as (
    select g.grp, g.ord,
           coalesce((select sum(va.amount * va.weight) from va where va.grp = g.grp), 0) as raw,
           coalesce((select sum(ded.unspent) from ded where ded.grp = g.grp), 0) as penalty
    from g
  ),
  gr as (
    select gr0.*, gr0.raw - gr0.penalty as fin,
           rank() over (order by gr0.raw - gr0.penalty desc) as rnk
    from gr0
  ),
  grm as (
    select gr.*, (case gr.rnk when 1 then 3 when 2 then 2 when 3 then 1.5 else 1 end)::numeric as mult
    from gr
  ),
  pay as (
    select inv.name, inv.own, inv.invested, inv.student,
           coalesce((select sum(va.amount * va.weight * grm.mult) from va join grm on grm.grp = va.grp
                     where va.name_key = inv.name_key), 0) as payout,
           round((select sum(va.amount * va.delay_ms) from va where va.name_key = inv.name_key)::numeric
                 / inv.invested) as delay
    from inv
    where inv.invested > 0
  ),
  pr as (
    select pay.*, rank() over (order by pay.payout desc, pay.delay asc) as rnk from pay where pay.student
  )
  select jsonb_build_object(
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
               'group', grm.grp, 'raw', grm.raw, 'penalty', grm.penalty, 'final', grm.fin,
               'rank', grm.rnk, 'multiplier', grm.mult,
               'deductions', coalesce((
                 select jsonb_agg(jsonb_build_object('name', d.name, 'unspent', d.unspent)
                                  order by d.unspent desc, d.name collate "C")
                 from ded d where d.grp = grm.grp), '[]'::jsonb))
             order by grm.rnk, grm.ord)
      from grm), '[]'::jsonb),
    'investors', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', pr.name, 'group', pr.own, 'invested', pr.invested,
               'unspent', 1000000 - pr.invested, 'payout', pr.payout, 'delayMs', pr.delay, 'rank', pr.rnk)
             order by pr.rnk, pr.name collate "C")
      from pr), '[]'::jsonb),
    'others', coalesce((
      select jsonb_agg(jsonb_build_object('name', pay.name, 'invested', pay.invested, 'payout', pay.payout)
             order by pay.payout desc, pay.name collate "C")
      from pay where not pay.student), '[]'::jsonb),
    'rocket', coalesce((select jsonb_agg(grm.grp order by grm.ord) from grm where grm.rnk = 1), '[]'::jsonb),
    'stockGods', coalesce((select jsonb_agg(pr.name order by pr.name collate "C") from pr where pr.rnk = 1), '[]'::jsonb)
  )
$$;

-- 去掉學生姓名明細，給大螢幕與學生端
create or replace function lab.public_results(r jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'groups', coalesce((select jsonb_agg(e.g - 'deductions' order by e.ord)
                        from jsonb_array_elements(r -> 'groups') with ordinality as e(g, ord)), '[]'::jsonb),
    'rocket', r -> 'rocket',
    'stockGods', coalesce((select jsonb_agg(jsonb_build_object('name', i ->> 'name', 'group', i ->> 'group', 'payout', i -> 'payout')
                                            order by (i ->> 'name') collate "C")
                           from jsonb_array_elements(r -> 'investors') as i
                           where (i ->> 'rank')::int = 1), '[]'::jsonb),
    -- 投資人數：學生＋業師、老師、助教、來賓（有投資的都算）
    'investorCount', jsonb_array_length(r -> 'investors') + coalesce(jsonb_array_length(r -> 'others'), 0)
  )
$$;

-- 現在可以公開的結果：股神獎還沒頒，就先拿掉股神
create or replace function lab.shown_results(cs lab.course) returns jsonb
language sql stable set search_path = '' as $$
  select lab.public_results(cs.results) || case when cs.god_revealed then '{}'::jsonb else jsonb_build_object('stockGods', '[]'::jsonb) end
$$;

-- 記錄走勢點；一秒內的連續變動合併成一點
create or replace function lab.record_point(c text, p_mark text) returns void
language plpgsql volatile set search_path = '' as $$
declare
  tot jsonb;
  last_id bigint;
  last_t timestamptz;
  last_mark text;
begin
  if p_mark = 'close' then
    select coalesce(jsonb_object_agg(g ->> 'group', g -> 'final'), '{}'::jsonb) into tot
    from lab.course cs, jsonb_array_elements(cs.results -> 'groups') g
    where cs.course = c;
  else
    tot := lab.totals(c);
  end if;
  select h.id, h.t, h.mark into last_id, last_t, last_mark
  from lab.history h where h.course = c order by h.id desc limit 1;
  if p_mark is null and last_id is not null and last_mark is null and now() - last_t < interval '1 second' then
    update lab.history set totals = tot where id = last_id;
  else
    insert into lab.history (course, t, totals, mark) values (c, now(), tot, p_mark);
  end if;
end
$$;

-- 頒獎中途有場次封盤、取消封盤、還原，步驟會增減，記著的第幾步就對不上了：大螢幕回到盤況，頒獎重新開始。
-- p_from：頒獎時只有已經走過這一步才要回到盤況；null＝頒獎照舊，只管總結和散場（那兩個畫面會公開所有封盤的場次）
create or replace function lab.leave_awards(p_from int) returns void
language sql volatile set search_path = '' as $$
  update lab.config set stage_mode = 'market', stage_step = 0
   where id = 1 and (stage_mode in ('summary', 'end') or (stage_mode = 'awards' and stage_step > p_from))
$$;

create or replace function lab.do_close(c text, p_at timestamptz) returns void
language plpgsql volatile set search_path = '' as $$
declare
  cs lab.course;
begin
  select * into cs from lab.course where course = c for update;
  update lab.course
     set closed_from = case when cs.phase = 'dark' then 'dark' else 'open' end,
         dark_left_ms = case when cs.phase = 'dark' then greatest(0, lab.ms(cs.dark_ends_at) - lab.ms(p_at)) end,
         results = lab.compute_results(c),
         phase = 'closed',
         closed_at = p_at
   where course = c;
  -- 這一場的步驟會插在大螢幕現在的前面（或已經在總結、散場）：回到盤況，不然下一次換頁就沒拆信封直接公開這一場
  perform lab.leave_awards(case when c = 'wed' then 0 end);
  -- 業師分數一起鎖定：上一次封盤後單獨重新開放的也收回
  update lab.judge j set reopened = false where j.course = c and j.reopened;
  perform lab.record_point(c, 'close');
  -- 暗盤時間到、晚一點才有人查詢而封盤時，封盤點也要畫在倒數結束的那一刻
  update lab.history h set t = p_at
   where h.id = (select max(h2.id) from lab.history h2 where h2.course = c) and h.mark = 'close';
  perform lab.bump();
end
$$;

-- 暗盤時間到就封盤（每次有人查詢狀態或下單時都會檢查）；回傳是否已封盤
create or replace function lab.expire_due(c text) returns boolean
language plpgsql volatile set search_path = '' as $$
declare
  cs lab.course;
begin
  select * into cs from lab.course where course = c;
  if cs.phase = 'dark' and now() >= cs.dark_ends_at then
    -- 兩場一起鎖、順序固定：兩場同時到期，或別人正在下單時，不會互相卡死
    perform 1 from lab.course co order by co.course for update;
    select * into cs from lab.course where course = c;
    if cs.phase = 'dark' and now() >= cs.dark_ends_at then
      perform lab.do_close(c, cs.dark_ends_at);
      return true;
    end if;
  end if;
  return cs.phase = 'closed';
end
$$;

-- 作品名稱的欄位在 score.sql 的 lab.placement。已經在用的資料庫先跑這一份時也要有，不然下面的函式會出錯；新的資料庫這時還沒有那張表
alter table if exists lab.placement add column if not exists work text not null default '';

-- 某組的公開資訊：作品名稱（組員和道具擺位一起填的）、slogan、封面版本、組員姓名（頒獎與暗盤輪播會顯示）
create or replace function lab.group_public(c text, g text) returns jsonb
language plpgsql stable set search_path = '' as $$
begin
  return (
    select jsonb_build_object(
      'work', coalesce((select p.work from lab.placement p where p.course = c and p.grp = g), ''),
      'slogan', coalesce((select gi.slogan from lab.group_info gi where gi.course = c and gi.grp = g), ''),
      'coverVer', (select case when gi.cover is not null then gi.cover_ver end from lab.group_info gi where gi.course = c and gi.grp = g),
      'memberNames', coalesce((select jsonb_agg(r.name order by r.name collate "C") from lab.roster r where r.course = c and r.grp = g), '[]'::jsonb)
    )
  );
end
$$;

create or replace function lab.public_course(c text) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  cs lab.course;
  hidden boolean;
  shown boolean;
  tot jsonb;
  v_groups jsonb;
begin
  select * into cs from lab.course where course = c;
  -- 暗盤、以及封盤後頒獎揭曉前：各組金額與名次都不公開
  shown := cs.phase = 'closed' and cs.results is not null and cs.revealed;
  hidden := cs.phase = 'dark' or (cs.phase = 'closed' and not shown);
  if shown then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', g ->> 'group', 'total', g -> 'final', 'rank', g -> 'rank',
             'members', (select count(*) from lab.roster ro where ro.course = c and ro.grp = g ->> 'group'))
             || lab.group_public(c, g ->> 'group')
           order by lab.group_num(g ->> 'group') nulls last, (g ->> 'group') collate "C"), '[]'::jsonb)
      into v_groups
      from jsonb_array_elements(cs.results -> 'groups') g;
  else
    tot := lab.totals(c);
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', x.grp,
             'total', case when hidden then null else x.v end,
             'rank', case when hidden then null else x.rk end,
             'members', x.cnt) || lab.group_public(c, x.grp)
           order by x.ord), '[]'::jsonb)
      into v_groups
      from (
        select u.grp, u.ord, (tot ->> u.grp)::numeric as v,
               rank() over (order by (tot ->> u.grp)::numeric desc) as rk,
               (select count(*) from lab.roster ro where ro.course = c and ro.grp = u.grp) as cnt
        from unnest(lab.groups(c)) with ordinality as u(grp, ord)
      ) x;
  end if;
  return jsonb_build_object(
    'course', c,
    'phase', cs.phase,
    'revealed', shown,
    'godRevealed', shown and cs.god_revealed,
    'openedAt', lab.ms(cs.opened_at),
    'darkAt', lab.ms(cs.dark_at),
    'darkEndsAt', lab.ms(cs.dark_ends_at),
    'closedAt', lab.ms(cs.closed_at),
    'presenting', case when cs.presenting is not null and cs.phase <> 'closed' then
                    jsonb_build_object('group', cs.presenting, 'startedAt', lab.ms(cs.presenting_at)) end,
    'presented', cs.presented,
    'angel', case when cs.angel_revealed then cs.angel end,
    'groups', v_groups,
    'students', (select count(*) from lab.roster r where r.course = c),
    'joined', (select count(*) from lab.roster r where r.course = c and lab.is_present(c, r.name_key)),
    'fullyInvested', (
      select count(*) from lab.roster r
      where r.course = c
        and (select coalesce(sum(a.amount), 0) from lab.alloc a where a.course = c and a.name_key = r.name_key) = 1000000),
    'results', case when shown then lab.shown_results(cs) end
  );
end
$$;

-- ---------- 大螢幕舞台：頒獎與業師總結 ----------

-- 頒獎的每一步（依兩場的封盤結果自動產生）：開場 → 每場（開場 → 天使投資獎 → 一飛沖天獎 → 股神獎，只頒第 1 名）→ 結束
-- 每個獎分兩步：envelope＝大螢幕只有封好的信封，業師在台上拆開唸出來；下一步才公布
create or replace function lab.award_steps() returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  steps jsonb := jsonb_build_array(jsonb_build_object('kind', 'title', 'label', '頒獎典禮開場'));
  c text;
  cs lab.course;
begin
  foreach c in array array['wed', 'thu'] loop
    select * into cs from lab.course co where co.course = c;
    if cs.phase <> 'closed' or cs.results is null then continue; end if;
    -- 每一場只頒第 1 名：天使投資獎 → 一飛沖天獎 → 股神獎（2026-11-24 調整）
    steps := steps || jsonb_build_array(
      jsonb_build_object('kind', 'intro', 'course', c, 'label', lab.course_label(c) || '：開場'),
      jsonb_build_object('kind', 'envelope', 'course', c, 'award', 'angel', 'label', lab.course_label(c) || '：拆信封，TNDA 天使投資獎'),
      jsonb_build_object('kind', 'angel', 'course', c, 'label', lab.course_label(c) || '：TNDA 天使投資獎'));
    if exists (select 1 from jsonb_array_elements(cs.results -> 'groups') g where (g ->> 'rank')::int = 1) then
      steps := steps || jsonb_build_array(
        jsonb_build_object('kind', 'envelope', 'course', c, 'award', 'rocket', 'label', lab.course_label(c) || '：拆信封，一飛沖天獎'),
        jsonb_build_object('kind', 'rocket', 'course', c, 'rank', 1, 'label', lab.course_label(c) || '：一飛沖天獎'));
    end if;
    -- 沒有人投資就沒有股神，不用拆信封
    if jsonb_array_length(cs.results -> 'stockGods') > 0 then
      steps := steps || jsonb_build_array(
        jsonb_build_object('kind', 'envelope', 'course', c, 'award', 'stockgod', 'label', lab.course_label(c) || '：拆信封，股神獎'));
    end if;
    steps := steps || jsonb_build_array(
      jsonb_build_object('kind', 'stockgod', 'course', c, 'label', lab.course_label(c) || '：股神獎'));
  end loop;
  return steps || jsonb_build_array(jsonb_build_object('kind', 'finale', 'label', '頒獎結束'));
end
$$;

create or replace function lab.award_scene(st jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  c text := st ->> 'course';
  cs lab.course;
  v jsonb := st;
begin
  if c is not null then select * into cs from lab.course co where co.course = c; end if;
  -- 頒獎中途有場次封盤或取消封盤時，步驟會前後移動；停在還沒揭曉的那一步也不能先露出結果
  -- （管理員按下一步／上一步時 apply_reveal 才揭曉）
  if (st ->> 'kind' in ('podium', 'rocket', 'stockgod', 'ranking') and not coalesce(cs.revealed, false))
     or (st ->> 'kind' = 'stockgod' and not coalesce(cs.god_revealed, false)) then
    return v || jsonb_build_object('hidden', true, 'groups', '[]'::jsonb, 'winners', '[]'::jsonb, 'investors', 0);
  end if;
  if st ->> 'kind' = 'angel' and not coalesce(cs.angel_revealed, false) then
    return v || jsonb_build_object('groups', '[]'::jsonb);
  end if;
  if st ->> 'kind' = 'intro' then
    v := v || jsonb_build_object(
      'groups', jsonb_array_length(cs.results -> 'groups'),
      'investors', (lab.public_results(cs.results) ->> 'investorCount')::int,
      'students', (select count(*) from lab.roster r where r.course = c));
  elsif st ->> 'kind' in ('podium', 'rocket') then
    v := v || jsonb_build_object('groups', coalesce((
      select jsonb_agg((g - 'deductions') || lab.group_public(c, g ->> 'group')
                       order by lab.group_num(g ->> 'group') nulls last)
      from jsonb_array_elements(cs.results -> 'groups') g
      where (g ->> 'rank')::int = (st ->> 'rank')::int), '[]'::jsonb));
  elsif st ->> 'kind' = 'stockgod' then
    v := v || jsonb_build_object(
      'winners', lab.public_results(cs.results) -> 'stockGods',
      'investors', (lab.public_results(cs.results) ->> 'investorCount')::int);
  elsif st ->> 'kind' = 'angel' then
    -- 還沒選得獎組別時 groups 是空的（大螢幕顯示「業師評分中」）
    v := v || jsonb_build_object('groups', coalesce((
      select jsonb_agg(jsonb_build_object('group', a.grp)
                       || lab.group_public(c, a.grp)
                       order by lab.group_num(a.grp) nulls last)
      from jsonb_array_elements_text(cs.angel) as a(grp)), '[]'::jsonb));
  elsif st ->> 'kind' = 'ranking' then
    v := v || jsonb_build_object('results', lab.shown_results(cs));
  elsif st ->> 'kind' = 'finale' then
    v := v || jsonb_build_object('courses', coalesce((
      select jsonb_agg(jsonb_build_object(
               'course', co.course,
               'rocket', co.results -> 'rocket',
               'stockGods', lab.shown_results(co) -> 'stockGods',
               'angel', case when co.angel_revealed then co.angel else '[]'::jsonb end) order by co.course desc)
      from lab.course co where co.phase = 'closed' and co.results is not null and co.revealed), '[]'::jsonb));
  end if;
  return v;
end
$$;

-- 業師總結「數字回顧」頁
create or replace function lab.recap() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'course', co.course,
           'students', (select count(*) from lab.roster r where r.course = co.course),
           'joined', (select count(*) from lab.roster r where r.course = co.course and lab.is_present(co.course, r.name_key)),
           'invested', (select coalesce(sum(a.amount), 0) from lab.alloc a where a.course = co.course),
           'investors', (select count(distinct a.name_key) from lab.alloc a where a.course = co.course),
           'rocket', case when co.revealed then co.results -> 'rocket' end,
           'stockGods', case when co.revealed and co.god_revealed then lab.public_results(co.results) -> 'stockGods' end,
           'angel', case when co.angel_revealed then co.angel end)
         order by co.course desc), '[]'::jsonb)
  from lab.course co
$$;

create or replace function lab.slide_scene(sl lab.slide) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'kind', sl.kind, 'id', sl.id, 'title', sl.title, 'subtitle', sl.subtitle, 'body', sl.body,
    'imageVer', case when sl.image is not null then sl.image_ver end,
    'label', coalesce(nullif(sl.title, ''), case sl.kind when 'recap' then '數字回顧' else '投影片' end))
  || case when sl.kind = 'recap' then jsonb_build_object('recap', lab.recap()) else '{}'::jsonb end
$$;

-- 大螢幕目前要顯示的內容（公開）
create or replace function lab.stage_public() returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  cfg lab.config;
  steps jsonb;
  n int;
  i int;
  sl lab.slide;
begin
  select * into cfg from lab.config c where c.id = 1;
  if cfg.stage_mode = 'awards' then
    steps := lab.award_steps();
    n := jsonb_array_length(steps);
    i := least(greatest(cfg.stage_step, 0), n - 1);
    return jsonb_build_object('mode', 'awards', 'step', i, 'total', n, 'scene', lab.award_scene(steps -> i));
  elsif cfg.stage_mode = 'summary' then
    select count(*) into n from lab.slide;
    if n = 0 then return jsonb_build_object('mode', 'market', 'step', 0, 'total', 0, 'scene', null); end if;
    i := least(greatest(cfg.stage_step, 0), n - 1);
    select * into sl from lab.slide order by pos, id offset i limit 1;
    return jsonb_build_object('mode', 'summary', 'step', i, 'total', n, 'scene', lab.slide_scene(sl));
  elsif cfg.stage_mode = 'end' then
    return jsonb_build_object('mode', 'end', 'step', 0, 'total', 1, 'scene', null);
  elsif cfg.stage_mode = 'guide' and exists (select 1 from lab.course co where co.course = cfg.active and co.phase = 'pending') then
    -- 開盤前的投資說明。內容都在網頁裡（src/ui/Guide.tsx），這裡只記第幾頁
    return jsonb_build_object('mode', 'guide', 'step', least(greatest(cfg.stage_step, 0), 2), 'total', 3, 'scene', null);
  end if;
  return jsonb_build_object('mode', 'market', 'step', 0, 'total', 0, 'scene', null);
end
$$;

-- 管理員看的舞台狀態：多了每一步的名稱（「下一步：…」）
create or replace function lab.admin_stage() returns jsonb
language sql stable set search_path = '' as $$
  select lab.stage_public() || jsonb_build_object(
    'awardLabels', (select coalesce(jsonb_agg(s ->> 'label' order by o), '[]'::jsonb)
                    from jsonb_array_elements(lab.award_steps()) with ordinality as x(s, o)),
    'slideLabels', (select coalesce(jsonb_agg(lab.slide_scene(sl) ->> 'label' order by sl.pos, sl.id), '[]'::jsonb)
                    from lab.slide sl))
$$;

-- 頒獎走到某場的「一飛沖天獎」那一步，該場各組的結果就公開（大螢幕、學生手機同步），走到「股神獎」才公開股神和個人名次；
-- 拆信封的那一步什麼都不公開。業師總結、散場時全部公開
create or replace function lab.apply_reveal() returns void
language plpgsql volatile set search_path = '' as $$
declare
  cfg lab.config;
begin
  select * into cfg from lab.config c where c.id = 1;
  if cfg.stage_mode in ('summary', 'end') then
    update lab.course set revealed = true, god_revealed = true
     where phase = 'closed' and results is not null and not (revealed and god_revealed);
    update lab.course set angel_revealed = true
     where phase = 'closed' and results is not null and not angel_revealed and jsonb_array_length(angel) > 0;
  elsif cfg.stage_mode = 'awards' then
    update lab.course co set revealed = true
     where co.phase = 'closed' and co.results is not null and not co.revealed
       and exists (select 1 from jsonb_array_elements(lab.award_steps()) with ordinality as x(s, o)
                   where x.s ->> 'kind' = 'rocket' and x.s ->> 'course' = co.course and x.o - 1 <= cfg.stage_step);
    update lab.course co set god_revealed = true
     where co.phase = 'closed' and co.results is not null and co.revealed and not co.god_revealed
       and exists (select 1 from jsonb_array_elements(lab.award_steps()) with ordinality as x(s, o)
                   where x.s ->> 'kind' = 'stockgod' and x.s ->> 'course' = co.course and x.o - 1 <= cfg.stage_step);
    -- 天使投資獎：走到（或走過）這一場的天使投資獎那一步，且已選了得獎組別，才公開
    update lab.course co set angel_revealed = true
     where co.phase = 'closed' and co.results is not null and not co.angel_revealed and jsonb_array_length(co.angel) > 0
       and exists (select 1 from jsonb_array_elements(lab.award_steps()) with ordinality as x(s, o)
                   where x.s ->> 'kind' = 'angel' and x.s ->> 'course' = co.course and x.o - 1 <= cfg.stage_step);
  end if;
end
$$;

create or replace function lab.public_state() returns jsonb
language plpgsql volatile set search_path = '' as $$
begin
  return (
    select jsonb_build_object(
      'version', cfg.version,
      'now', lab.ms(clock_timestamp()),
      'active', cfg.active,
      'darkMs', cfg.dark_ms,
      'courses', jsonb_build_object('wed', lab.public_course('wed'), 'thu', lab.public_course('thu')),
      'stage', lab.stage_public(),
      -- 當天時間、發表順序、互評期間（score.sql）；分數和互評內容不在這裡
      'event', lab.public_event())
    from lab.config cfg where cfg.id = 1);
end
$$;

-- 某個人的資料（只有自己的投資）。學生：名單上有的場次；其他身分：兩場都有（沒有自己的組）
create or replace function lab.me(k text) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  res jsonb := '{}'::jsonb;
  c text;
  v_role text := lab.role_of(k);
  v_own text;
  v_name text;
  cs lab.course;
  v_roster_name text;
  v_alloc jsonb;
  v_weighted jsonb;
  v_inv numeric;
  v_result jsonb;
  v_ded numeric;
  inv jsonb;
begin
  select a.name into v_name from lab.account a where a.name_key = k;
  foreach c in array array['wed', 'thu'] loop
    v_own := null;
    if v_role = 'student' then
      -- 注意：查不到時 select into 會把變數設成 null，所以名字另外接，不能直接蓋掉 v_name
      select ro.grp, ro.name into v_own, v_roster_name from lab.roster ro where ro.course = c and ro.name_key = k;
      if not found then continue; end if;
      v_name := coalesce(v_name, v_roster_name);
    end if;
    select * into cs from lab.course co where co.course = c;
    select coalesce(jsonb_object_agg(a.grp, a.amount), '{}'::jsonb), coalesce(sum(a.amount), 0)
      into v_alloc, v_inv
      from lab.alloc a where a.course = c and a.name_key = k;
    select coalesce(jsonb_object_agg(w.grp, w.v), '{}'::jsonb) into v_weighted
      from (select lt.grp, sum(lt.amount * lt.weight) as v from lab.lot lt
            where lt.course = c and lt.name_key = k group by lt.grp) w;
    v_result := null;
    v_ded := null;
    -- 頒獎揭曉該場第一名之後才公開；個人名次等股神獎頒完
    if cs.phase = 'closed' and cs.results is not null and cs.revealed then
      if v_role = 'student' then
        -- 用 name_key 比對：名單重新匯入改了大小寫、或帳號名與名單名寫法不同時也找得到
        select i into inv from jsonb_array_elements(cs.results -> 'investors') i where lab.name_key(i ->> 'name') = k;
        if inv is not null then
          v_result := jsonb_build_object('payout', inv -> 'payout', 'rank', case when cs.god_revealed then inv -> 'rank' end,
                                         'of', case when cs.god_revealed then jsonb_array_length(cs.results -> 'investors') end);
        end if;
        select coalesce((
          select (d ->> 'unspent')::numeric
          from jsonb_array_elements(cs.results -> 'groups') g, jsonb_array_elements(g -> 'deductions') d
          where g ->> 'group' = v_own and lab.name_key(d ->> 'name') = k), 0) into v_ded;
      else
        select i into inv from jsonb_array_elements(cs.results -> 'others') i where lab.name_key(i ->> 'name') = k;
        if inv is not null then
          v_result := jsonb_build_object('payout', inv -> 'payout', 'rank', null, 'of', null);
        end if;
      end if;
    end if;
    res := res || jsonb_build_object(c, jsonb_build_object(
      'course', c, 'group', v_own, 'alloc', v_alloc, 'weighted', v_weighted, 'invested', v_inv,
      'remaining', 1000000 - v_inv, 'result', v_result, 'deducted', v_ded,
      'awaiting', cs.phase = 'closed' and not cs.revealed));
  end loop;
  return jsonb_build_object('name', v_name, 'role', v_role, 'courses', res);
end
$$;

create or replace function lab.visible_history(c text, after_id bigint) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'id', h.id, 't', lab.ms(h.t), 'totals', h.totals, 'mark', h.mark)) order by h.id), '[]'::jsonb)
  from lab.history h
  join lab.course cs on cs.course = h.course
  where h.course = c
    and h.id >= coalesce(after_id, 0)
    and (cs.phase not in ('dark', 'closed') or cs.revealed or cs.dark_history_id is null or h.id <= cs.dark_history_id)
    and (h.mark is distinct from 'close' or cs.revealed)
$$;

-- 信封裡該放誰：天使投資獎、一飛沖天獎是組別，股神獎是人名
create or replace function lab.envelope_winners(cs lab.course, award text) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(case award
    when 'angel' then (select jsonb_agg(a.grp order by lab.group_num(a.grp) nulls last, a.grp collate "C") from jsonb_array_elements_text(cs.angel) as a(grp))
    when 'rocket' then cs.results -> 'rocket'
    when 'stockgod' then cs.results -> 'stockGods'
  end, '[]'::jsonb)
$$;

-- 這一場的三個信封，封盤後才有。from：得獎人是哪一組（只有股神獎有）；packed：放進信封時的得獎名單，還沒放是 null
create or replace function lab.envelope_list(cs lab.course) returns jsonb
language sql stable set search_path = '' as $$
  select case when cs.phase = 'closed' and cs.results is not null then (
    select jsonb_agg(jsonb_build_object('award', w.award, 'winners', lab.envelope_winners(cs, w.award), 'packed', cs.envelopes -> w.award)
                     || case when w.award = 'stockgod' then jsonb_build_object('from', (
                          select coalesce(jsonb_agg(i ->> 'group' order by g.o), '[]'::jsonb)
                          from jsonb_array_elements_text(cs.results -> 'stockGods') with ordinality as g(name, o)
                          join jsonb_array_elements(cs.results -> 'investors') i on i ->> 'name' = g.name)) else '{}'::jsonb end
                     order by w.o)
    from (values (1, 'angel'), (2, 'rocket'), (3, 'stockgod')) as w(o, award)) else '[]'::jsonb end
$$;

-- 信封放好了（後台和負責放卡片的助理共用）：回傳錯誤，成功是 null。
-- p_winners＝畫面上看到的得獎名單，和現在的不一樣就不收；null＝還沒放（按錯時收回）
create or replace function lab.pack_envelope(p_course text, p_award text, p_winners jsonb) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  v_winners jsonb := case when jsonb_typeof(p_winners) = 'array' then p_winners end;
  cs lab.course;
begin
  if p_course is null or p_course not in ('wed', 'thu') then return lab.err('bad_course', '場次錯誤'); end if;
  if p_award is null or p_award not in ('angel', 'rocket', 'stockgod') then return lab.err('bad_award', '沒有這個獎'); end if;
  select * into cs from lab.course co where co.course = p_course for update;
  if v_winners is not null then
    if cs.phase <> 'closed' or cs.results is null then return lab.err('bad_phase', '封盤之後才知道得獎組'); end if;
    if jsonb_array_length(v_winners) = 0 then return lab.err('no_winner', '還沒有得獎組'); end if;
    if v_winners <> lab.envelope_winners(cs, p_award) then return lab.err('winners_changed', '得獎組剛剛換了，請看一下再放'); end if;
  end if;
  update lab.course co
     set envelopes = case when v_winners is null then co.envelopes - p_award else co.envelopes || jsonb_build_object(p_award, v_winners) end
   where co.course = p_course;
  -- 後台和助理的手機都要看到最新的
  perform lab.bump();
  return null;
end
$$;

create or replace function lab.admin_course(c text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'phase', cs.phase,
    'groups', to_jsonb(lab.groups(c)),
    'angel', cs.angel,
    'revealed', cs.revealed,
    'godRevealed', cs.god_revealed,
    'envelopes', lab.envelope_list(cs),
    'order', to_jsonb(lab.present_order(c)),
    'orderSet', exists (select 1 from jsonb_array_elements_text(cs.present_order) e(grp) where e.grp = any (lab.groups(c))),
    'students', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', s.name, 'group', s.grp, 'invested', s.inv, 'remaining', 1000000 - s.inv,
               'joined', lab.is_present(c, s.name_key))
             order by s.name collate "C")
      from (
        select r.name, r.grp, r.name_key,
               (select coalesce(sum(a.amount), 0) from lab.alloc a where a.course = c and a.name_key = r.name_key) as inv
        from lab.roster r where r.course = c
      ) s), '[]'::jsonb),
    'reopenTo', case when cs.phase = 'closed' then
                  case when cs.closed_from = 'dark' and coalesce(cs.dark_left_ms, 0) > 0 then 'dark' else 'open' end
                end,
    'reopenDarkLeftMs', case when cs.phase = 'closed' and cs.closed_from = 'dark' then cs.dark_left_ms end
  )
  from lab.course cs where cs.course = c
$$;

create or replace function lab.admin_overview() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'active', cfg.active,
    'darkMs', cfg.dark_ms,
    'roster', coalesce((
      select jsonb_agg(jsonb_build_object('name', r.name, 'course', r.course, 'group', r.grp)
                       order by r.course desc, r.name collate "C")
      from lab.roster r), '[]'::jsonb),
    'courses', jsonb_build_object('wed', lab.admin_course('wed'), 'thu', lab.admin_course('thu')),
    'stage', lab.admin_stage(),
    'groupInfo', jsonb_build_object(
      'wed', (select coalesce(jsonb_agg(jsonb_build_object('group', u.g, 'slogan', coalesce(gi.slogan, ''),
                'coverVer', case when gi.cover is not null then gi.cover_ver end) order by u.o), '[]'::jsonb)
              from unnest(lab.groups('wed')) with ordinality as u(g, o)
              left join lab.group_info gi on gi.course = 'wed' and gi.grp = u.g),
      'thu', (select coalesce(jsonb_agg(jsonb_build_object('group', u.g, 'slogan', coalesce(gi.slogan, ''),
                'coverVer', case when gi.cover is not null then gi.cover_ver end) order by u.o), '[]'::jsonb)
              from unnest(lab.groups('thu')) with ordinality as u(g, o)
              left join lab.group_info gi on gi.course = 'thu' and gi.grp = u.g)),
    'slides', (select coalesce(jsonb_agg(jsonb_build_object('id', sl.id, 'kind', sl.kind, 'title', sl.title,
                 'subtitle', sl.subtitle, 'body', sl.body,
                 'imageVer', case when sl.image is not null then sl.image_ver end) order by sl.pos, sl.id), '[]'::jsonb)
               from lab.slide sl),
    'accounts', (select coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'role', a.role,
                   'hasPassword', a.pw_hash is not null, 'locked', lab.login_locked_until(a) is not null,
                   'pin', a.pin, 'fails', a.fails, 'loggedIn', a.login_at is not null, 'keeper', a.keeper)
                   order by array_position(array['admin', 'student', 'mentor', 'teacher', 'staff', 'guest'], a.role), a.name collate "C"), '[]'::jsonb)
                 from lab.account a
                 where a.role <> 'student' or exists (select 1 from lab.roster r where r.name_key = a.name_key))
  )
  from lab.config cfg where cfg.id = 1
$$;

-- =====================================================================
-- 對外 RPC（網頁呼叫）：成功回傳資料；業務錯誤回傳 {"error": 代碼, "message": 說明}
-- =====================================================================

-- 公開狀態。since = 前端手上的版本；沒變就只回 {unchanged: true}
create or replace function public.lab_state(since bigint default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_since bigint := since;
  v_version bigint;
begin
  perform lab.expire_due('wed');
  perform lab.expire_due('thu');
  select cfg.version into v_version from lab.config cfg where cfg.id = 1;
  if v_since is not null and v_since = v_version then
    return jsonb_build_object('unchanged', true, 'version', v_version, 'now', lab.ms(clock_timestamp()));
  end if;
  return lab.public_state();
end
$$;

-- 走勢（暗盤期間不含暗盤後的點）。after_* = 前端已有的最後一點 id（含該點，因為最後一點可能被合併更新）
create or replace function public.lab_history(after_wed bigint default 0, after_thu bigint default 0) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_wed bigint := after_wed;
  v_thu bigint := after_thu;
begin
  perform lab.expire_due('wed');
  perform lab.expire_due('thu');
  return jsonb_build_object('wed', lab.visible_history('wed', v_wed), 'thu', lab.visible_history('thu', v_thu));
end
$$;

-- 登入：姓名＋密碼（學生＝生日後四碼；其他人＝名牌背面的 4 碼數字。帳號都是助教先建好的，不能自己註冊）→ 發給手機一個憑證 token
-- 舊版用姓名直接登入的函式移除（參數名稱改了，要先 drop）
drop function if exists public.lab_me(text);
drop function if exists public.lab_invest(text, text, text, numeric);

drop function if exists public.lab_login(text, text, text);

create or replace function public.lab_login(name text, password text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_input text := name;
  v_key text := lab.name_key(name);
  v_pw text := password;
  acc lab.account;
  v_ip text := lab.client_ip();
  v_n int;
  v_until timestamptz;
  v_wait text;
  v_token text;
  v_active text;
begin
  if length(coalesce(v_input, '')) > 100 or length(coalesce(v_pw, '')) > 100 then
    return lab.err('bad_login', '姓名或密碼太長');
  end if;
  -- 要封盤就先封（會鎖場次），再鎖帳號
  select cfg.active into v_active from lab.config cfg where cfg.id = 1;
  perform lab.expire_due(v_active);
  select * into acc from lab.account a where a.name_key = v_key for update;
  if not found or (acc.role = 'student' and not exists (select 1 from lab.roster r where r.name_key = v_key)) then
    return lab.err('not_in_roster', format('查無「%s」，學生請打本名，其他人照名牌上的名字', left(lab.norm_name(v_input), 40)));
  end if;
  if acc.pw_hash is null then
    return lab.err('no_password', '尚未設定密碼，請洽助教');
  end if;
  v_until := lab.login_locked_until(acc, v_ip);
  if v_until is not null then
    v_wait := ceil(extract(epoch from v_until - now()) / 60);
    v_wait := case when v_wait::int >= 120 then ceil(v_wait::int / 60.0) || ' 小時' else v_wait || ' 分鐘' end;
    -- 後台帳號：登入頁會多一個連結到備用密碼（Login.tsx）
    return case when acc.role = 'admin'
      then lab.err('admin_locked', format('錯太多次，%s後再試，急的話用備用密碼', v_wait))
      else lab.err('locked', format('錯太多次，%s後再試，急的話請助教解鎖', v_wait)) end;
  end if;
  if lab.pw_hash(acc.salt, coalesce(v_pw, '')) <> acc.pw_hash then
    if acc.role = 'admin' then
      -- 後台帳號嚴很多，不分來源（第 3 次 5 分鐘、第 6 次 30 分鐘、之後每 3 次 12 小時）：一天最多猜 6 次左右。
      -- 被別人亂猜到鎖住時，已經登入的不受影響，也還能用備用密碼進後台解鎖
      update lab.account a
         set fails = a.fails + 1,
             locked_until = case when (a.fails + 1) % 3 = 0 then
               now() + case when a.fails + 1 >= 9 then interval '12 hours' when a.fails + 1 >= 6 then interval '30 minutes' else interval '5 minutes' end end
       where a.name_key = v_key;
    else
      -- 密碼只有 4 碼：同一個來源一直猜錯就越鎖越久（第 5 次 1 分鐘、第 10 次 30 分鐘、之後每 5 次 12 小時），登入成功才歸零。
      -- 只鎖那個來源：名字是公開的，別人故意猜錯時，本人從別的網路還能登入。換很多個來源猜的，總共每 50 次整個帳號鎖 12 小時
      v_n := coalesce((acc.tries -> v_ip ->> 'n')::int, 0) + 1;
      update lab.account a
         set fails = a.fails + 1,
             locked_until = case when (a.fails + 1) % 50 = 0 then now() + interval '12 hours' end,
             tries = a.tries || jsonb_build_object(v_ip, jsonb_build_object('n', v_n, 'until', case when v_n % 5 = 0 then
               now() + case when v_n >= 15 then interval '12 hours' when v_n >= 10 then interval '30 minutes' else interval '1 minute' end end))
       where a.name_key = v_key;
    end if;
    return lab.err('bad_password',
      case when acc.role = 'student' then '密碼不對，請輸入生日四碼，例如 0926'
           else '密碼不對，請再輸入一次 4 碼數字' end);
  end if;
  update lab.account a set fails = 0, locked_until = null, tries = a.tries - v_ip, login_at = now() where a.name_key = v_key;
  delete from lab.session s where s.name_key = v_key and s.created_at <= now() - interval '60 days';
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into lab.session (token_hash, name_key) values (lab.token_hash(v_token), v_key);
  perform lab.mark_present(v_active, v_key);
  return jsonb_build_object('token', v_token, 'me', lab.me(v_key));
end
$$;

-- 登出：這個憑證馬上失效（別台裝置的登入不受影響）
create or replace function public.lab_logout(token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  delete from lab.session s where s.token_hash = lab.token_hash(token);
  return jsonb_build_object('ok', true);
end
$$;

-- 重新整理自己的資料；同時記錄「出席目前這一場」（手機每 15 秒一次）
create or replace function public.lab_me(token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
  v_active text;
begin
  if v_key is null then return lab.err('bad_session', '請重新登入'); end if;
  select cfg.active into v_active from lab.config cfg where cfg.id = 1;
  perform lab.expire_due(v_active);
  perform lab.mark_present(v_active, v_key);
  return lab.me(v_key);
end
$$;

-- 自己名牌上的大頭。登入後問一次就好，所以不放在定時查詢的 lab_me 裡；沒有就是 null
create or replace function public.lab_face(token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
begin
  if v_key is null then return lab.err('bad_session', '請重新登入'); end if;
  return jsonb_build_object('face', (select f.face from lab.face f where f.name_key = v_key));
end
$$;

-- 股神獎得主的大頭，大螢幕頒獎時用。不用登入，所以只給已經在大螢幕上公布名字的人：{名字: 大頭}
create or replace function public.lab_god_faces() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(g.name, f.face), '{}'::jsonb)
    from lab.course co
    cross join lateral jsonb_array_elements_text(co.results -> 'stockGods') as g(name)
    join lab.face f on f.name_key = lab.name_key(g.name)
   where co.revealed and co.god_revealed
$$;

-- 大螢幕下面那排小人物：這一場登入過的人一人一個。只在開盤中和暗盤給，只給號碼、大頭和最近投的那一筆，沒有名字。
-- seen＝大螢幕已經有大頭的最大號碼，之後的才送大頭（一張幾百個字，不用每次都送）
-- 暗盤只說「有投」（bet 變大），不說投哪一組、多少錢；也只看暗盤開始以後的，不然撤回原本那一筆會看得出來
create or replace function public.lab_crowd(course text, seen bigint default 0) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('people', coalesce((
    select jsonb_agg(jsonb_build_object('n', p.seat)
                     || case when p.seat > coalesce(seen, 0) then jsonb_build_object('face', f.face) else '{}'::jsonb end
                     || case when b.id is null then '{}'::jsonb
                             when co.phase = 'open' then jsonb_build_object('bet', b.id, 'group', b.grp, 'amount', b.amount)
                             else jsonb_build_object('bet', b.id) end
                     order by p.seat)
      from lab.presence p
      left join lab.face f on f.name_key = p.name_key
      left join lateral (select lt.id, lt.grp, lt.amount from lab.lot lt
                          where lt.course = co.course and lt.name_key = p.name_key and (co.phase = 'open' or lt.at > co.dark_at)
                          order by lt.id desc limit 1) b on true
     where p.course = co.course and co.phase in ('open', 'dark')), '[]'::jsonb))
    from lab.course co where co.course = lab_crowd.course
$$;

-- 負責放卡片的助理：三個信封要放誰、放好了沒。不是負責的人回傳 {keeper: false}；
-- 已經在另一支手機打開過（見 account.keeper_session）：envelopes 是 null
create or replace function lab.keeper_view(k text, p_session text) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce((
    select jsonb_build_object('keeper', true, 'envelopes', case when a.keeper_session = p_session then
             (select jsonb_object_agg(cs.course, lab.envelope_list(cs)) from lab.course cs) end)
    from lab.account a where a.name_key = k and a.role = 'staff' and a.keeper), jsonb_build_object('keeper', false))
$$;

create or replace function public.lab_keeper(token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
  v_session text := lab.token_hash(token);
begin
  if v_key is null then return lab.err('bad_session', '請重新登入'); end if;
  -- 還沒有手機打開過，或那支手機已經登出：就是這一支
  update lab.account a set keeper_session = v_session
   where a.name_key = v_key and a.role = 'staff' and a.keeper and a.keeper_session is distinct from v_session
     and not exists (select 1 from lab.session s where s.token_hash = a.keeper_session and s.name_key = v_key);
  return lab.keeper_view(v_key, v_session);
end
$$;

create or replace function public.lab_keeper_envelope(token text, course text, award text, winners jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
  v_session text := lab.token_hash(token);
  v_error jsonb;
begin
  if v_key is null then return lab.err('bad_session', '請重新登入'); end if;
  if lab.keeper_view(v_key, v_session) ->> 'envelopes' is null then return lab.err('forbidden', '你不能改得獎信封'); end if;
  v_error := lab.pack_envelope(course, award, winners);
  if v_error is not null then return v_error; end if;
  return lab.keeper_view(v_key, v_session);
end
$$;

-- 下單：把某組的投資設成 amount（絕對值）。所有規則在這裡驗證
create or replace function public.lab_invest(token text, course text, grp text, amount numeric) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
  v_course text := course;
  v_grp text := grp;
  v_amount numeric := amount;
  v_role text;
  v_own text;
  cs lab.course;
  v_others numeric;
  v_current numeric;
begin
  if v_key is null then return lab.err('bad_session', '請重新登入'); end if;
  if v_course is null or v_course not in ('wed', 'thu') then
    return lab.err('bad_course', '場次錯誤');
  end if;
  v_role := lab.role_of(v_key);
  if v_role = 'admin' then return lab.err('forbidden', '後台帳號不能投資'); end if;
  if v_role = 'student' then
    if not exists (select 1 from lab.roster r where r.name_key = v_key) then
      return lab.err('not_in_roster', '查無此姓名');
    end if;
    select r.grp into v_own from lab.roster r where r.course = v_course and r.name_key = v_key;
    if v_own is null then
      return lab.err('not_in_course', format('你不在%s的名單中', lab.course_label(v_course)));
    end if;
  end if;

  perform lab.expire_due(v_course);
  -- 鎖住這一場：同一場的下單一筆一筆處理，餘額不會被同時扣兩次
  select * into cs from lab.course co where co.course = v_course for update;

  if cs.phase = 'pending' then return lab.err('not_open', '還沒開盤'); end if;
  if cs.phase = 'closed' then return lab.err('closed', '已封盤'); end if;
  if v_grp is null or not (v_grp = any (lab.groups(v_course))) then
    return lab.err('unknown_group', '沒有這個組別');
  end if;
  if v_own is not null and v_grp = v_own then return lab.err('own_group', '不能投自己組'); end if;
  if v_amount is null or v_amount < 0 or v_amount <> trunc(v_amount) then
    return lab.err('bad_amount', '金額格式錯誤');
  end if;

  select coalesce(sum(a.amount), 0) into v_others
    from lab.alloc a where a.course = v_course and a.name_key = v_key and a.grp <> v_grp;
  if v_others + v_amount > 1000000 then return lab.err('over_budget', '餘額不足'); end if;

  select coalesce(max(a.amount), 0) into v_current
    from lab.alloc a where a.course = v_course and a.name_key = v_key and a.grp = v_grp;
  if v_current <> v_amount then
    if v_amount = 0 then
      delete from lab.alloc a where a.course = v_course and a.name_key = v_key and a.grp = v_grp;
    else
      insert into lab.alloc (course, name_key, grp, amount) values (v_course, v_key, v_grp, v_amount::bigint)
      on conflict on constraint alloc_pkey do update set amount = excluded.amount;
    end if;
    insert into lab.presence (course, name_key) values (v_course, v_key) on conflict do nothing;
    perform lab.record_point(v_course, null);
    perform lab.bump();
  end if;
  return lab.me(v_key);
end
$$;

-- ---------- 管理員（每次都驗證密碼） ----------

create or replace function public.lab_admin_check(pw text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  return jsonb_build_object('ok', true);
end
$$;

create or replace function public.lab_admin_overview(pw text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  perform lab.expire_due('wed');
  perform lab.expire_due('thu');
  return lab.admin_overview();
end
$$;

create or replace function public.lab_admin_set_active(pw text, course text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_course is null or v_course not in ('wed', 'thu') then return lab.err('bad_course', '場次錯誤'); end if;
  update lab.config set active = v_course where id = 1;
  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- action：open 開盤、dark 進入暗盤、close 立即封盤、reopen 取消封盤
create or replace function public.lab_admin_phase(pw text, course text, action text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_action text := action;
  cs lab.course;
  v_dark_ms int;
  v_last record;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_course is null or v_course not in ('wed', 'thu') then return lab.err('bad_course', '場次錯誤'); end if;
  perform lab.expire_due(v_course);
  select * into cs from lab.course co where co.course = v_course for update;

  if v_action = 'open' then
    if cs.phase <> 'pending' then return lab.err('bad_phase', '只有「未開盤」時可以開盤'); end if;
    if coalesce(array_length(lab.groups(v_course), 1), 0) < 2 then
      return lab.err('no_groups', '名單裡至少要有兩組才能開盤');
    end if;
    update lab.course set phase = 'open', opened_at = now() where lab.course.course = v_course;
    -- 投資說明到這裡結束，大螢幕換成投資即時
    update lab.config set stage_mode = 'market', stage_step = 0 where id = 1 and stage_mode = 'guide';
    perform lab.record_point(v_course, 'open');

  elsif v_action = 'dark' then
    if cs.phase <> 'open' then return lab.err('bad_phase', '只有「開盤中」可以進入暗盤'); end if;
    perform lab.record_point(v_course, 'dark');
    select cfg.dark_ms into v_dark_ms from lab.config cfg where cfg.id = 1;
    update lab.course
       set phase = 'dark',
           dark_at = now(),
           dark_ends_at = now() + make_interval(secs => v_dark_ms / 1000.0),
           dark_history_id = (select max(h.id) from lab.history h where h.course = v_course)
     where lab.course.course = v_course;

  elsif v_action = 'close' then
    if cs.phase not in ('open', 'dark') then return lab.err('bad_phase', '只有「開盤中」或「暗盤」可以封盤'); end if;
    perform lab.do_close(v_course, now());
    return lab.admin_overview();

  elsif v_action = 'reopen' then
    -- 取消封盤（誤按時用）：撤回結算、保留投資。暗盤中手動封盤且還有剩餘時間 → 回到暗盤；否則回到開盤中
    if cs.phase <> 'closed' then return lab.err('bad_phase', '只有「已封盤」可以取消封盤'); end if;
    -- 業師分數跟著解開，之前確認的得獎組作廢
    perform lab.angel_unconfirm(v_course);
    select h.id, h.mark into v_last from lab.history h where h.course = v_course order by h.id desc limit 1;
    if v_last.mark = 'close' then delete from lab.history h where h.id = v_last.id; end if;
    if cs.closed_from = 'dark' and coalesce(cs.dark_left_ms, 0) > 0 then
      update lab.course
         set phase = 'dark',
             dark_ends_at = now() + make_interval(secs => cs.dark_left_ms / 1000.0),
             results = null, closed_at = null, closed_from = null, dark_left_ms = null, revealed = false,
             angel_revealed = false, god_revealed = false,
             -- 封盤期間不算報告時間：正在報告的組從取消封盤這一刻接著計時
             presenting_at = cs.presenting_at + (now() - cs.closed_at)
       where lab.course.course = v_course;
    else
      update lab.course
         set phase = 'open', dark_at = null, dark_ends_at = null, dark_history_id = null,
             results = null, closed_at = null, closed_from = null, dark_left_ms = null, revealed = false,
             angel_revealed = false, god_revealed = false,
             presenting_at = cs.presenting_at + (now() - cs.closed_at)
       where lab.course.course = v_course;
    end if;
    perform lab.leave_awards(-1);

  else
    return lab.err('bad_action', '未知的操作');
  end if;

  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- 某組上台：開始報告（三個時段自動計時）。grp 傳 null 或空字串 = 停止計時（沒有組在報告）
create or replace function public.lab_admin_present(pw text, course text, grp text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_grp text := nullif(btrim(coalesce(grp, '')), '');
  cs lab.course;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_course is null or v_course not in ('wed', 'thu') then return lab.err('bad_course', '場次錯誤'); end if;
  perform lab.expire_due(v_course);
  select * into cs from lab.course co where co.course = v_course for update;
  if cs.phase = 'closed' then return lab.err('bad_phase', '已封盤，不能再開始報告'); end if;
  if v_grp is not null and not (v_grp = any (lab.groups(v_course))) then
    return lab.err('unknown_group', '沒有這個組別');
  end if;
  if v_grp is null then
    update lab.course set presenting = null, presenting_at = null where lab.course.course = v_course;
  else
    update lab.course
       set presenting = v_grp, presenting_at = now(),
           presented = cs.presented || jsonb_build_object(v_grp, lab.ms(now()))
     where lab.course.course = v_course;
  end if;
  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- 跳到正在報告那組的某個時段（pitch 簡報／demo 演示／review 講評）：把開始報告的時間往前推，
-- 計時直接從該時段開頭算起；已經下的單加權不變
create or replace function public.lab_admin_present_jump(pw text, course text, stage text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_offset bigint;
  cs lab.course;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_course is null or v_course not in ('wed', 'thu') then return lab.err('bad_course', '場次錯誤'); end if;
  v_offset := case stage when 'pitch' then 0 when 'demo' then 180000 when 'review' then 600000 end;
  if v_offset is null then return lab.err('bad_stage', '時段錯誤'); end if;
  perform lab.expire_due(v_course);
  select * into cs from lab.course co where co.course = v_course for update;
  if cs.phase = 'closed' then return lab.err('bad_phase', '已封盤'); end if;
  if cs.presenting is null then return lab.err('not_presenting', '目前沒有組在報告'); end if;
  update lab.course set presenting_at = now() - make_interval(secs => v_offset / 1000.0)
   where lab.course.course = v_course;
  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- TNDA 天使投資獎（業師評分）：選這一場的得獎組別（可複選＝並列；傳空陣列＝清除）
create or replace function public.lab_admin_angel(pw text, course text, groups jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_groups jsonb := coalesce(groups, '[]'::jsonb);
  g text;
  v_clean jsonb := '[]'::jsonb;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_course is null or v_course not in ('wed', 'thu') then return lab.err('bad_course', '場次錯誤'); end if;
  if jsonb_typeof(v_groups) <> 'array' then return lab.err('bad_groups', '組別格式錯誤'); end if;
  for g in select jsonb_array_elements_text(v_groups) loop
    if not (g = any (lab.groups(v_course))) then return lab.err('unknown_group', '沒有這個組別'); end if;
    if not v_clean ? g then v_clean := v_clean || to_jsonb(g); end if;
  end loop;
  perform 1 from lab.course co where co.course = v_course for update;
  update lab.course
     set angel = v_clean,
         -- 手動選獎（備用）：不是從分數確認出來的
         angel_confirmed_at = null,
         -- 已經揭曉過又改得獎組別：重新揭曉（頒獎走到那一步時再公開）
         angel_revealed = angel_revealed and v_clean = angel and jsonb_array_length(v_clean) > 0
   where lab.course.course = v_course;
  perform lab.apply_reveal();
  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- 得獎信封放好了；winners 不給＝還沒放（見 lab.pack_envelope）
create or replace function public.lab_admin_envelope(pw text, course text, award text, winners jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_error jsonb;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  -- 分成兩句：同一句裡 admin_overview 看不到剛剛改的
  v_error := lab.pack_envelope(course, award, winners);
  if v_error is not null then return v_error; end if;
  return lab.admin_overview();
end
$$;

-- 哪一位助理負責放卡片：打開後，他登入會多一頁「得獎信封」。之前登入的手機都要重新登入，第一支打開的才看得到；換手機就關掉再打開一次
create or replace function public.lab_admin_keeper(pw text, name text, keeper boolean) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.name_key(name);
  v_keeper boolean := coalesce(keeper, false);
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  update lab.account a set keeper = v_keeper, keeper_session = null where a.name_key = v_key and a.role = 'staff';
  if not found then return lab.err('not_found', '找不到這位助理'); end if;
  if v_keeper then delete from lab.session s where s.name_key = v_key; end if;
  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- 發表順序（1/7 抽籤）：groups 依上台先後排列；傳空陣列＝清除（依組號）
create or replace function public.lab_admin_order(pw text, course text, groups jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_groups jsonb := coalesce(groups, '[]'::jsonb);
  g text;
  v_clean jsonb := '[]'::jsonb;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_course is null or v_course not in ('wed', 'thu') then return lab.err('bad_course', '場次錯誤'); end if;
  if jsonb_typeof(v_groups) <> 'array' then return lab.err('bad_groups', '組別格式錯誤'); end if;
  for g in select jsonb_array_elements_text(v_groups) loop
    if not (g = any (lab.groups(v_course))) then return lab.err('unknown_group', '沒有這個組別'); end if;
    if v_clean ? g then return lab.err('duplicate_group', '同一組不能排兩次'); end if;
    v_clean := v_clean || to_jsonb(g);
  end loop;
  update lab.course set present_order = v_clean where lab.course.course = v_course;
  perform lab.bump(); -- 順序和預定上台時間也在公開狀態裡
  return lab.admin_overview();
end
$$;

-- 重置某一場（彩排用）：清除投資、走勢、結果與登入紀錄，名單保留
create or replace function public.lab_admin_reset(pw text, course text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_course is null or v_course not in ('wed', 'thu') then return lab.err('bad_course', '場次錯誤'); end if;
  perform 1 from lab.course co where co.course = v_course for update;
  if exists (select 1 from lab.course co where co.course = v_course and co.angel_confirmed_at is not null) then
    return lab.err('angel_confirmed', '已經確認天使投資獎的得獎組，要還原請先取消確認');
  end if;
  -- 只清投資和盤況：業師分數、互評都不動
  delete from lab.alloc a where a.course = v_course;
  delete from lab.history h where h.course = v_course;
  delete from lab.presence p where p.course = v_course;
  update lab.course
     set phase = 'pending', opened_at = null, dark_at = null, dark_ends_at = null, closed_at = null,
         dark_history_id = null, closed_from = null, dark_left_ms = null, results = null, revealed = false,
         presenting = null, presenting_at = null, presented = '{}'::jsonb, angel = '[]'::jsonb, angel_revealed = false,
         god_revealed = false, envelopes = '{}'::jsonb
   where lab.course.course = v_course;
  perform lab.leave_awards(-1);
  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- 匯入名單。entries = [{name, course: 'wed'|'thu', group}]；apply = false 只預覽
-- 只取代 entries 裡出現的課堂；已封盤的場次不能改。
-- 姓名寫成「舊名→新名」＝同一個人改名：帳號、投資、互評、成績都跟著搬
-- errors 會擋下匯入；warnings 不擋，但預覽時要給助教看
create or replace function public.lab_admin_roster(pw text, entries jsonb, apply boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_entries jsonb := entries;
  v_apply boolean := coalesce(apply, false);
  v_errors text[] := '{}';
  v_clean jsonb := '[]'::jsonb;
  -- 和 v_clean 相同，但改名的人 key 用舊的：拿來和資料庫裡現在的名單比對
  v_cmp jsonb;
  -- 改名：新的 key → {was: 舊的 key, name: 新名字}
  v_renames jsonb := '{}'::jsonb;
  v_seen jsonb := '{}'::jsonb;
  v_courses text[];
  v_summary jsonb := '[]'::jsonb;
  v_dropped jsonb := '[]'::jsonb;
  v_groups text[];
  e jsonb;
  i int := 0;
  v_parts text[];
  v_name text;
  v_course text;
  v_group text;
  v_key text;
  v_was text;
  c text;
  cs lab.course;
  v_warnings text[];
  v_changed boolean;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_entries is null or jsonb_typeof(v_entries) <> 'array' then return lab.err('bad_roster', '名單格式錯誤'); end if;
  -- 寫入時先鎖住兩場：匯入途中不會有人下單（下單也是先鎖場次），也不會剛好被封盤
  if v_apply then perform 1 from lab.course co order by co.course for update; end if;

  for e in select x from jsonb_array_elements(v_entries) x loop
    i := i + 1;
    v_name := lab.norm_name(e ->> 'name');
    v_was := null;
    v_parts := regexp_match(v_name, '^(.*?)\s*(?:→|->)\s*(.*)$');
    if v_parts is not null then
      v_was := lower(v_parts[1]);
      v_name := v_parts[2];
    end if;
    v_course := e ->> 'course';
    v_group := regexp_replace(btrim(coalesce(e ->> 'group', '')), '\s+', ' ', 'g');
    if v_name = '' then v_errors := v_errors || format('第 %s 筆：姓名是空的', i); continue; end if;
    if length(v_name) > 40 then v_errors := v_errors || format('第 %s 筆：姓名太長', i); continue; end if;
    if v_course is null or v_course not in ('wed', 'thu') then
      v_errors := v_errors || format('第 %s 筆：課堂要寫 %s 或 %s', i, lab.course_label('wed'), lab.course_label('thu')); continue;
    end if;
    if v_group = '' then v_errors := v_errors || format('第 %s 筆：組別是空的', i); continue; end if;
    if length(v_group) > 60 then v_errors := v_errors || format('第 %s 筆：組別名稱太長', i); continue; end if;
    v_key := lower(v_name);
    if v_seen ? (v_course || ':' || v_key) then
      v_errors := v_errors || format('第 %s 筆：「%s」在%s重複出現', i, v_name, lab.course_label(v_course));
      continue;
    end if;
    v_seen := v_seen || jsonb_build_object(v_course || ':' || v_key, true);
    -- 不然匯入後後台帳號會變成學生（見 ensure_student_accounts），助教就登不進後台
    if lab.role_of(v_key) = 'admin' then v_errors := v_errors || format('第 %s 筆：「%s」是後台帳號的名字，不能放進學生名單', i, v_name); continue; end if;
    -- 只改大小寫、空白：本來就是同一個人
    if v_was is not null and v_was <> v_key then
      if not exists (select 1 from lab.roster r where r.name_key = v_was) then
        v_errors := v_errors || format('第 %s 筆：現在的名單沒有「%s」，不能改名成「%s」', i, v_parts[1], v_name); continue;
      end if;
      if exists (select 1 from lab.roster r where r.name_key = v_key) then
        v_errors := v_errors || format('第 %s 筆：現在的名單已經有「%s」，不能把「%s」改成同一個名字', i, v_name, v_parts[1]); continue;
      end if;
      if coalesce(v_renames -> v_key ->> 'was', v_was) <> v_was
         or exists (select 1 from jsonb_each(v_renames) as t(k, x) where t.x ->> 'was' = v_was and t.k <> v_key) then
        v_errors := v_errors || format('第 %s 筆：「%s」改名的寫法前後不一樣', i, v_parts[1]); continue;
      end if;
      if exists (select 1 from lab.roster r join lab.course co on co.course = r.course where r.name_key = v_was and co.phase = 'closed') then
        v_errors := v_errors || format('第 %s 筆：「%s」有一場已經封盤，結果已凍結，不能改名', i, v_parts[1]); continue;
      end if;
      v_renames := v_renames || jsonb_build_object(v_key, jsonb_build_object('was', v_was, 'name', v_name));
    end if;
    v_clean := v_clean || jsonb_build_array(jsonb_build_object('name', v_name, 'course', v_course, 'group', v_group, 'key', v_key));
  end loop;
  if jsonb_array_length(v_clean) = 0 and coalesce(array_length(v_errors, 1), 0) = 0 then
    v_errors := v_errors || '沒有讀到任何名單資料'::text;
  end if;
  v_errors := v_errors || array(
    select format('「%s」在%s還是舊名字，兩堂都要改成「%s」', x ->> 'name', lab.course_label(x ->> 'course'), t.r ->> 'name')
    from jsonb_array_elements(v_clean) x join jsonb_each(v_renames) as t(k, r) on t.r ->> 'was' = x ->> 'key');
  -- 評過分的業師變成學生，他的分數就不見了
  v_errors := v_errors || array(
    select distinct format('「%s」是業師，已經評過分，不能放進學生名單。剛好同名的話，請把學生的名字寫得不一樣', a.name)
    from jsonb_array_elements(v_clean) x join lab.account a on a.name_key = x ->> 'key' and a.role = 'mentor'
    where exists (select 1 from lab.score sc where sc.name_key = a.name_key and num_nonnulls(sc.creative, sc.visual, sc.experience) > 0));

  v_courses := array(
    select distinct x ->> 'course' as co from jsonb_array_elements(v_clean) x
    order by co desc  -- wed、thu
  );
  select coalesce(jsonb_agg(x || jsonb_build_object('key', coalesce(v_renames -> (x ->> 'key') ->> 'was', x ->> 'key')) order by o), '[]'::jsonb)
    into v_cmp from jsonb_array_elements(v_clean) with ordinality as t(x, o);

  foreach c in array v_courses loop
    select * into cs from lab.course co where co.course = c;
    if cs.phase = 'closed' then
      v_errors := v_errors || format('%s已封盤，結果已凍結；要改名單請先重置該場', lab.course_label(c));
    end if;
    v_groups := array(
      select s.g from (select distinct x ->> 'group' as g from jsonb_array_elements(v_clean) x where x ->> 'course' = c) s
      order by lab.group_num(s.g) nulls last, s.g collate "C"
    );
    v_summary := v_summary || jsonb_build_array(jsonb_build_object(
      'course', c,
      'students', (select count(*) from jsonb_array_elements(v_clean) x where x ->> 'course' = c),
      'groups', coalesce((
        select jsonb_agg(jsonb_build_object('group', u.g, 'count',
                 (select count(*) from jsonb_array_elements(v_clean) x where x ->> 'course' = c and x ->> 'group' = u.g))
               order by u.o)
        from unnest(v_groups) with ordinality as u(g, o)), '[]'::jsonb)));
    -- 組名改了：業師分數、投資和各組資料要跟著搬；有分數卻找不到對應的新組就擋下
    v_errors := v_errors || array(
      select format('%s的「%s」已經有業師分數，名單裡找不到對應的新組名', lab.course_label(c), mv.old_grp)
      from lab.group_moves(c, v_cmp) mv
      where mv.new_grp is null and exists (select 1 from lab.score sc where sc.course = c and sc.grp = mv.old_grp
                                             and num_nonnulls(sc.creative, sc.visual, sc.experience) > 0));
    if coalesce(array_length(v_groups, 1), 0) < 2 then
      v_errors := v_errors || format('%s只有 %s 組，至少要兩組才能投資', lab.course_label(c), coalesce(array_length(v_groups, 1), 0));
    end if;
    v_dropped := v_dropped || coalesce((
      -- 每一筆投資在新名單裡會變成投給哪一組（改組名的跟著改）
      with al as (
        select a.name_key, a.grp as old_grp, coalesce(mv.new_grp, a.grp) as grp
        from lab.alloc a left join lab.group_moves(c, v_cmp) mv on mv.old_grp = a.grp
        where a.course = c)
      select jsonb_agg(t.d order by t.ord, t.d ->> 'name')
      from (
        select jsonb_build_object('name', coalesce(ro.name, s.name_key), 'course', c, 'reason', '已不在名單中，投資會被清除') as d, 1 as ord
        from (select distinct al.name_key from al) s
        left join lab.roster ro on ro.course = c and ro.name_key = s.name_key
        where not exists (select 1 from jsonb_array_elements(v_cmp) x where x ->> 'course' = c and x ->> 'key' = s.name_key)
          -- 業師、老師、助理、來賓本來就不在名單上，投資保留（除非這次被加進學生名單）
          and not (exists (select 1 from lab.account ac where ac.name_key = s.name_key and ac.role <> 'student')
                   and not exists (select 1 from jsonb_array_elements(v_cmp) x where x ->> 'key' = s.name_key))
        union all
        select jsonb_build_object('name', x ->> 'name', 'course', c, 'reason', format('改到「%s」，原本投給這組的錢會退回', x ->> 'group')), 2
        from jsonb_array_elements(v_cmp) x
        join al on al.name_key = x ->> 'key' and al.grp = x ->> 'group'
        where x ->> 'course' = c
        union all
        select jsonb_build_object('name', x ->> 'name', 'course', c, 'reason', format('「%s」已不存在，投給這組的錢會退回', al.old_grp)), 3
        from jsonb_array_elements(v_cmp) x
        join al on al.name_key = x ->> 'key'
        where x ->> 'course' = c and not (al.grp = any (v_groups))
      ) t), '[]'::jsonb);
  end loop;
  -- 來賓變成學生，但沒有修另一堂（這次沒有匯入的那一場）
  v_dropped := v_dropped || coalesce((
    select jsonb_agg(distinct jsonb_build_object('name', ac.name, 'course', a.course, 'reason', '變成學生後不在這一場的名單中，投資會被清除'))
    from lab.alloc a join lab.account ac on ac.name_key = a.name_key and ac.role <> 'student'
    join lab.course co on co.course = a.course and co.phase <> 'closed'
    where not (a.course = any (v_courses)) and exists (select 1 from jsonb_array_elements(v_clean) x where x ->> 'key' = a.name_key)
      and not exists (select 1 from lab.roster r where r.course = a.course and r.name_key = a.name_key)), '[]'::jsonb);
  v_warnings := lab.roster_warnings(v_courses, v_clean, v_cmp, v_renames);

  if v_apply and coalesce(array_length(v_errors, 1), 0) = 0 then
    for v_key, v_was, v_name in select t.k, t.x ->> 'was', t.x ->> 'name' from jsonb_each(v_renames) as t(k, x) loop
      perform lab.rename_student(v_was, v_key, v_name);
    end loop;
    foreach c in array v_courses loop perform lab.move_groups(c, v_clean); end loop;
    delete from lab.roster r where r.course = any (v_courses);
    insert into lab.roster (course, name_key, name, grp)
    select x ->> 'course', x ->> 'key', x ->> 'name', x ->> 'group' from jsonb_array_elements(v_clean) x;
    perform lab.ensure_student_accounts();
    foreach c in array array['wed', 'thu'] loop
      select * into cs from lab.course co where co.course = c;
      -- 沒有匯入的那一場也要看：來賓剛變成學生，他在沒有修的那一場投的錢要退回
      continue when cs.phase = 'closed';
      v_groups := lab.groups(c);
      delete from lab.alloc a
       where a.course = c
         and ((not exists (select 1 from lab.roster ro where ro.course = c and ro.name_key = a.name_key)
               and lab.role_of(a.name_key) = 'student')
              or exists (select 1 from lab.roster ro where ro.course = c and ro.name_key = a.name_key and ro.grp = a.grp)
              or not (a.grp = any (v_groups)));
      v_changed := found or c = any (v_courses);
      delete from lab.presence p
       where p.course = c
         and lab.role_of(p.name_key) = 'student'
         and not exists (select 1 from lab.roster ro where ro.course = c and ro.name_key = p.name_key);
      -- 台上的組、手動選的得獎組不在新名單裡（也沒有對應的新組名）：拿掉
      update lab.course co
         set presenting = case when co.presenting = any (v_groups) then co.presenting end,
             presenting_at = case when co.presenting = any (v_groups) then co.presenting_at end,
             angel = (select coalesce(jsonb_agg(g.grp order by g.ord), '[]'::jsonb)
                      from jsonb_array_elements_text(co.angel) with ordinality as g(grp, ord) where g.grp = any (v_groups))
       where co.course = c;
      if v_changed and cs.phase in ('open', 'dark') then perform lab.record_point(c, null); end if;
    end loop;
    perform lab.bump();
  end if;

  return jsonb_build_object(
    'ok', coalesce(array_length(v_errors, 1), 0) = 0,
    'applied', v_apply and coalesce(array_length(v_errors, 1), 0) = 0,
    'errors', to_jsonb(v_errors),
    'entries', coalesce((select jsonb_agg(x - 'key') from jsonb_array_elements(v_clean) x), '[]'::jsonb),
    'courses', to_jsonb(v_courses),
    'summary', v_summary,
    'dropped', v_dropped,
    'warnings', to_jsonb(v_warnings)
  );
end
$$;

-- 完整結算（含姓名），給管理員下載 CSV
create or replace function public.lab_admin_results(pw text, course text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_results jsonb;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_course is null or v_course not in ('wed', 'thu') then return lab.err('bad_course', '場次錯誤'); end if;
  perform lab.expire_due(v_course);
  select co.results into v_results from lab.course co where co.course = v_course;
  if v_results is null then return lab.err('no_results', '這一場還沒有結算結果'); end if;
  return v_results;
end
$$;

-- ---------- 大螢幕舞台控制（頒獎、業師總結） ----------

-- 封面照片與投影片圖片另外抓（檔案大，不放在每 0.7 秒查詢一次的狀態裡）
create or replace function public.lab_group_cover(course text, grp text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('cover', (select gi.cover from lab.group_info gi where gi.course = $1 and gi.grp = $2))
$$;

create or replace function public.lab_slide_image(id bigint) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('image', (select sl.image from lab.slide sl where sl.id = $1))
$$;

-- action：guide（開盤前的投資說明，step 是第幾頁）／market（盤況）／awards（從頭開始頒獎）／summary（從頭開始業師總結）／next／prev／goto（step）
create or replace function public.lab_admin_stage(pw text, action text, step int default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_action text := action;
  v_step int := step;
  cfg lab.config;
  n int;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  perform lab.expire_due('wed');
  perform lab.expire_due('thu');
  -- 先鎖場次再鎖設定，和下單的順序相同（反過來會互相卡死）
  perform 1 from lab.course co order by co.course for update;
  select * into cfg from lab.config c where c.id = 1 for update;
  if v_action in ('market', 'awards', 'summary', 'end') then
    if v_action = 'summary' and not exists (select 1 from lab.slide) then
      return lab.err('no_slides', '還沒有任何總結投影片');
    end if;
    update lab.config set stage_mode = v_action, stage_step = 0 where id = 1;
  elsif v_action = 'guide' then
    -- 只在開盤前：不能蓋掉正在跑的投資畫面和頒獎
    if cfg.stage_mode not in ('market', 'guide') or not exists (select 1 from lab.course co where co.course = cfg.active and co.phase = 'pending') then
      return lab.err('bad_stage', '開盤前才能放投資說明');
    end if;
    update lab.config set stage_mode = 'guide', stage_step = least(greatest(coalesce(v_step, 0), 0), 2) where id = 1;
  elsif v_action in ('next', 'prev', 'goto') then
    if cfg.stage_mode not in ('awards', 'summary') then return lab.err('bad_stage', '請先開始頒獎或總結'); end if;
    if cfg.stage_mode = 'awards' then n := jsonb_array_length(lab.award_steps());
    else select count(*) into n from lab.slide; end if;
    update lab.config
       set stage_step = least(greatest(case v_action when 'next' then cfg.stage_step + 1
                                                     when 'prev' then cfg.stage_step - 1
                                                     else coalesce(v_step, cfg.stage_step) end, 0), n - 1)
     where id = 1;
  else
    return lab.err('bad_action', '未知的操作');
  end if;
  perform lab.apply_reveal();
  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- 各組作品：slogan 與封面（cover = 'data:image/jpeg;base64,…'；clear_cover = true 刪除封面）
create or replace function public.lab_admin_group(pw text, course text, grp text, slogan text default null,
                                                     cover text default null, clear_cover boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_grp text := grp;
  v_slogan text := slogan;
  v_cover text := cover;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_course is null or v_course not in ('wed', 'thu') then return lab.err('bad_course', '場次錯誤'); end if;
  if v_grp is null or not (v_grp = any (lab.groups(v_course))) then return lab.err('unknown_group', '沒有這個組別'); end if;
  if v_slogan is not null and length(v_slogan) > 200 then return lab.err('too_long', 'slogan 最多 200 字'); end if;
  if v_cover is not null and (v_cover !~ '^data:image/(jpeg|png|webp);base64,' or length(v_cover) > 3000000) then
    return lab.err('bad_cover', '封面必須是 JPEG／PNG／WebP 圖片，而且不能超過 2 MB');
  end if;
  insert into lab.group_info (course, grp) values (v_course, v_grp) on conflict do nothing;
  update lab.group_info gi
     set slogan = coalesce(btrim(v_slogan), gi.slogan),
         cover = case when coalesce(clear_cover, false) then null else coalesce(v_cover, gi.cover) end,
         cover_ver = gi.cover_ver + case when v_cover is not null or coalesce(clear_cover, false) then 1 else 0 end
   where gi.course = v_course and gi.grp = v_grp;
  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- 業師總結投影片：整份取代。slides = [{id?, kind: title|text|recap, title, subtitle, body, image?}]
-- image 欄位沒給 → 保留原本的圖；給 null → 刪除；給 data URL → 換圖
create or replace function public.lab_admin_slides(pw text, slides jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_slides jsonb := slides;
  e jsonb;
  i int := 0;
  v_id bigint;
  v_keep bigint[] := '{}';
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_slides is null or jsonb_typeof(v_slides) <> 'array' or jsonb_array_length(v_slides) > 60 then
    return lab.err('bad_slides', '投影片格式錯誤（最多 60 頁）');
  end if;
  for e in select x from jsonb_array_elements(v_slides) x loop
    if coalesce(e ->> 'kind', 'text') not in ('title', 'text', 'recap') then return lab.err('bad_slides', '投影片類型錯誤'); end if;
    if length(coalesce(e ->> 'title', '')) > 200 or length(coalesce(e ->> 'subtitle', '')) > 300 or length(coalesce(e ->> 'body', '')) > 3000 then
      return lab.err('too_long', '投影片文字太長');
    end if;
    if e ? 'image' and e ->> 'image' is not null
       and ((e ->> 'image') !~ '^data:image/(jpeg|png|webp);base64,' or length(e ->> 'image') > 3000000) then
      return lab.err('bad_image', '圖片必須是 JPEG／PNG／WebP，而且不能超過 2 MB');
    end if;
  end loop;
  for e in select x from jsonb_array_elements(v_slides) x loop
    i := i + 1;
    v_id := nullif(e ->> 'id', '')::bigint;
    if v_id is null or not exists (select 1 from lab.slide sl where sl.id = v_id) then
      insert into lab.slide (pos, kind, title, subtitle, body) values (i, coalesce(e ->> 'kind', 'text'), '', '', '')
      returning lab.slide.id into v_id;
    end if;
    update lab.slide sl
       set pos = i, kind = coalesce(e ->> 'kind', 'text'),
           title = coalesce(e ->> 'title', ''), subtitle = coalesce(e ->> 'subtitle', ''), body = coalesce(e ->> 'body', ''),
           image = case when e ? 'image' then e ->> 'image' else sl.image end,
           image_ver = sl.image_ver + case when e ? 'image' then 1 else 0 end
     where sl.id = v_id;
    v_keep := v_keep || v_id;
  end loop;
  delete from lab.slide sl where not (sl.id = any (v_keep));
  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- 後台裡的整頁內容。known＝手上那一份的更新時間：沒有變就不再傳一次（一份大約 2 MB）
create or replace function public.lab_admin_page(pw text, page text, known double precision default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  p lab.site_page;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  select * into p from lab.site_page sp where sp.id = page;
  if not found then return jsonb_build_object('updatedAt', null, 'html', null); end if;
  return jsonb_build_object('updatedAt', lab.ms(p.updated_at), 'html', case when known is distinct from lab.ms(p.updated_at)::double precision then p.html end);
end
$$;

-- 換成新的一版；html 是 null 就拿掉
create or replace function public.lab_admin_page_save(pw text, page text, html text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_html text := html;
  v_at timestamptz := clock_timestamp();
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if page is null or page not in ('rehearsal', 'tv', 'public') then return lab.err('bad_page', '沒有這一頁'); end if;
  if v_html is null then
    delete from lab.site_page sp where sp.id = page;
    perform lab.bump();
    return jsonb_build_object('updatedAt', null);
  end if;
  if length(v_html) > 8000000 then return lab.err('too_big', '檔案太大，最多 8 MB'); end if;
  if v_html !~* '<html' then return lab.err('bad_page', '這不是網頁檔'); end if;
  insert into lab.site_page (id, html, updated_at) values (page, v_html, v_at)
  on conflict (id) do update set html = excluded.html, updated_at = excluded.updated_at;
  perform lab.bump();
  return jsonb_build_object('updatedAt', lab.ms(v_at));
end
$$;

-- 名牌大頭整批換掉：faces = {名字: data URL}，這次沒有給的人就變回小雞。
-- 回傳對不上帳號的名字（沒有存）和還沒有大頭的帳號
create or replace function public.lab_admin_faces_save(pw text, faces jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if faces is null or jsonb_typeof(faces) <> 'object' then return lab.err('bad_face', '大頭的格式不對'); end if;
  if (select count(*) from jsonb_object_keys(faces)) > 300 then return lab.err('bad_face', '一次最多 300 張'); end if;
  if exists (select 1 from jsonb_each(faces) e
              where jsonb_typeof(e.value) <> 'string' or length(e.value #>> '{}') > 12000
                 or (e.value #>> '{}') !~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$') then
    return lab.err('bad_face', '大頭要是 52×52 的 PNG');
  end if;
  delete from lab.face f where not exists (select 1 from jsonb_object_keys(faces) k where lab.name_key(k) = f.name_key);
  insert into lab.face as f (name_key, face)
  select a.name_key, max(e.value) from jsonb_each_text(faces) e join lab.account a on a.name_key = lab.name_key(e.key)
   group by a.name_key
  on conflict (name_key) do update set face = excluded.face, updated_at = now() where f.face <> excluded.face;
  return jsonb_build_object(
    'saved', (select count(*) from lab.face),
    'unknown', (select coalesce(jsonb_agg(k order by k), '[]'::jsonb) from jsonb_object_keys(faces) k
                 where not exists (select 1 from lab.account a where a.name_key = lab.name_key(k))),
    'missing', (select coalesce(jsonb_agg(a.name order by a.name), '[]'::jsonb) from lab.account a
                 where not exists (select 1 from lab.face f where f.name_key = a.name_key)));
end
$$;

-- 帳號：entries = [{name, role: student|mentor|teacher|staff|guest, password?, reset?, unlock?}]
-- student：名單上要有這個人，設定密碼（生日後四碼）；其他身分：沒有就建立，密碼沒給就產生隨機 4 碼，有給就照給的。
-- reset：重新產生 4 碼（原本的登入會失效）；unlock：只解除「錯太多次」的鎖定，密碼和登入不變
create or replace function public.lab_admin_account_save(pw text, entries jsonb, apply boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_apply boolean := coalesce(apply, false);
  v_errors text[] := '{}';
  e jsonb;
  i int := 0;
  v_name text;
  v_key text;
  v_role text;
  v_pw text;
  acc lab.account;
  v_created int := 0;
  v_updated int := 0;
  v_seen text[] := '{}';
  -- 這次自動產生的密碼
  v_passwords jsonb := '[]'::jsonb;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if entries is null or jsonb_typeof(entries) <> 'array' then return lab.err('bad_accounts', '帳號格式錯誤'); end if;
  if v_apply then perform 1 from lab.course co order by co.course for update; end if;
  perform lab.ensure_student_accounts();
  for e in select x from jsonb_array_elements(entries) x loop
    i := i + 1;
    v_name := lab.norm_name(e ->> 'name');
    v_key := lab.name_key(v_name);
    v_role := coalesce(e ->> 'role', 'student');
    v_pw := nullif(lab.norm_name(e ->> 'password'), '');
    if v_name = '' or length(v_name) > 40 then v_errors := v_errors || format('第 %s 筆：姓名是空的或太長', i); continue; end if;
    -- 後台帳號只能解鎖，不能在這裡建立
    if v_role not in ('student', 'mentor', 'teacher', 'staff', 'guest') and not (v_role = 'admin' and coalesce(e ->> 'unlock', '') = 'true') then
      v_errors := v_errors || format('第 %s 筆：身分錯誤', i); continue;
    end if;
    if v_key = any (v_seen) then v_errors := v_errors || format('第 %s 筆：「%s」重複了', i, v_name); continue; end if;
    v_seen := v_seen || v_key;
    if v_pw is not null and length(v_pw) > 40 then v_errors := v_errors || format('第 %s 筆：密碼太長', i); continue; end if;
    select * into acc from lab.account a where a.name_key = v_key;
    if e ->> 'unlock' = 'true' then
      if not found then v_errors := v_errors || format('第 %s 筆：沒有「%s」這個帳號', i, v_name); continue; end if;
      if v_apply then update lab.account a set fails = 0, locked_until = null, tries = '{}'::jsonb where a.name_key = v_key; end if;
      v_updated := v_updated + 1;
      continue;
    end if;
    if found and acc.role = 'admin' then
      v_errors := v_errors || format('第 %s 筆：「%s」是後台帳號，不能在這裡改', i, v_name); continue;
    end if;
    if v_role = 'student' then
      if not exists (select 1 from lab.roster r where r.name_key = v_key) then
        v_errors := v_errors || format('第 %s 筆：「%s」不在學生名單上', i, v_name); continue;
      end if;
      if v_pw is null then v_errors := v_errors || format('第 %s 筆：「%s」沒有密碼', i, v_name); continue; end if;
      if v_apply then perform lab.set_password(v_key, v_pw); end if;
      v_updated := v_updated + 1;
    else
      if found and acc.role = 'student' then
        v_errors := v_errors || format('第 %s 筆：「%s」是學生，不能改成別的身分', i, v_name); continue;
      end if;
      if not found then
        if v_apply then
          insert into lab.account (name_key, name, role) values (v_key, v_name, v_role)
          on conflict (name_key) do update set name = excluded.name, role = excluded.role;
          if v_pw is null then
            v_pw := lab.random_password();
            v_passwords := v_passwords || jsonb_build_array(jsonb_build_object('name', v_name, 'password', v_pw));
          end if;
          perform lab.set_password(v_key, v_pw);
        end if;
        v_created := v_created + 1;
      else
        if acc.role = 'mentor' and v_role <> 'mentor' and exists (
             select 1 from lab.score sc where sc.name_key = v_key and num_nonnulls(sc.creative, sc.visual, sc.experience) > 0) then
          v_errors := v_errors || format('第 %s 筆：「%s」已經評過分，不能改成別的身分', i, v_name); continue;
        end if;
        if v_apply then
          -- 本來不是業師的人改成業師：換一組新密碼，原本的登入失效
          if v_pw is null and (e ->> 'reset' = 'true' or (acc.role <> 'mentor' and v_role = 'mentor')) then
            v_pw := lab.random_password();
            v_passwords := v_passwords || jsonb_build_array(jsonb_build_object('name', v_name, 'password', v_pw));
          end if;
          update lab.account a set role = v_role, name = v_name, keeper = a.keeper and v_role = 'staff' where a.name_key = v_key;
          if v_pw is not null then perform lab.set_password(v_key, v_pw); end if;
        end if;
        v_updated := v_updated + 1;
      end if;
    end if;
  end loop;
  if v_apply then perform lab.ensure_judges(); end if; -- 新業師馬上就能評分
  if v_apply and coalesce(array_length(v_errors, 1), 0) = 0 then perform lab.bump(); end if;
  return jsonb_build_object(
    'ok', coalesce(array_length(v_errors, 1), 0) = 0,
    'applied', v_apply,
    'errors', to_jsonb(v_errors[1:30]),
    'created', v_created,
    'updated', v_updated,
    'passwords', v_passwords);
end
$$;

-- 刪除業師、老師、助理、來賓的帳號（連同他的投資）；學生帳號跟著名單，不能在這裡刪
create or replace function public.lab_admin_account_delete(pw text, name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.name_key(name);
  c text;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  -- 鎖住兩場和帳號：刪除途中不會有人用這個帳號登入或下單
  perform 1 from lab.course co order by co.course for update;
  perform 1 from lab.account a where a.name_key = v_key for update;
  if not exists (select 1 from lab.account a where a.name_key = v_key and a.role <> 'student') then
    return lab.err('not_found', '找不到這個帳號，或是學生（學生跟著名單）');
  end if;
  if lab.role_of(v_key) = 'admin' then return lab.err('is_admin', '後台帳號不能在這裡刪除'); end if;
  if exists (select 1 from lab.score sc where sc.name_key = v_key and num_nonnulls(sc.creative, sc.visual, sc.experience) > 0) then
    return lab.err('has_scores', '這位業師已經評過分，不能刪除；不採計請取消勾選參與評審');
  end if;
  foreach c in array array['wed', 'thu'] loop
    if exists (select 1 from lab.course co where co.course = c and co.phase = 'closed')
       and exists (select 1 from lab.alloc a where a.course = c and a.name_key = v_key) then
      return lab.err('closed', '已封盤場次有投資，不能刪除');
    end if;
  end loop;
  delete from lab.alloc a where a.name_key = v_key;
  delete from lab.session s where s.name_key = v_key;
  delete from lab.score sc where sc.name_key = v_key;
  delete from lab.judge j where j.name_key = v_key;
  delete from lab.presence p where p.name_key = v_key;
  delete from lab.account a where a.name_key = v_key;
  foreach c in array array['wed', 'thu'] loop
    if exists (select 1 from lab.course co where co.course = c and co.phase in ('open', 'dark')) then
      perform lab.record_point(c, null);
    end if;
  end loop;
  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- ---------- 預設資料 ----------
select lab.ensure_student_accounts();
-- 業師總結的預設投影片（之後在管理員頁修改）
insert into lab.slide (pos, kind, title, subtitle, body)
select v.pos, v.kind, v.title, v.subtitle, v.body
from (values (1, 'title', '業師總結', '一場體驗如何發生 × VSAI 互動機台原型實戰', ''),
             (2, 'recap', '數字回顧', '', ''),
             (3, 'text', '謝謝大家', 'TNDA · Next D', '')) as v(pos, kind, title, subtitle, body)
where not exists (select 1 from lab.slide) and not (select q.is_called from lab.slide_id_seq q); -- 助教全部刪掉過就不要再放回來

-- ---------- 權限：網頁（anon）只能呼叫上面的 RPC ----------

revoke all on all tables in schema lab from public;
revoke all on all functions in schema lab from public;
do $$
declare
  fn text;
  has_role boolean;
begin
  foreach fn in array array[
    'lab_state(bigint)', 'lab_history(bigint, bigint)', 'lab_me(text)', 'lab_face(text)', 'lab_god_faces()', 'lab_crowd(text, bigint)', 'lab_admin_faces_save(text, jsonb)',
    'lab_invest(text, text, text, numeric)', 'lab_admin_check(text)', 'lab_admin_overview(text)',
    'lab_admin_set_active(text, text)', 'lab_admin_phase(text, text, text)', 'lab_admin_reset(text, text)',
    'lab_admin_roster(text, jsonb, boolean)', 'lab_admin_results(text, text)',
    'lab_login(text, text)', 'lab_admin_page(text, text, double precision)', 'lab_admin_page_save(text, text, text)', 'lab_logout(text)', 'lab_group_cover(text, text)', 'lab_slide_image(bigint)',
    'lab_admin_stage(text, text, integer)', 'lab_admin_group(text, text, text, text, text, boolean)',
    'lab_admin_slides(text, jsonb)', 'lab_admin_account_save(text, jsonb, boolean)', 'lab_admin_account_delete(text, text)',
    'lab_admin_present(text, text, text)', 'lab_admin_angel(text, text, jsonb)', 'lab_admin_envelope(text, text, text, jsonb)', 'lab_admin_keeper(text, text, boolean)',
    'lab_keeper(text)', 'lab_keeper_envelope(text, text, text, jsonb)', 'lab_admin_order(text, text, jsonb)',
    'lab_admin_present_jump(text, text, text)'
  ] loop
    execute format('revoke all on function public.%s from public', fn);
    select exists (select 1 from pg_roles where rolname = 'anon') into has_role;
    if has_role then
      execute format('grant execute on function public.%s to anon, authenticated', fn);
    end if;
  end loop;
end
$$;

-- 讓 Supabase 的 API 立即看到新函式
notify pgrst, 'reload schema';
