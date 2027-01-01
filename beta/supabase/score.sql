-- =====================================================================
-- 期末提報評分系統：業師評分、學生互評、道具擺位、學期成績匯出
--
-- 接在 schema.sql 後面執行；可以重複執行（會更新函式、保留資料）。
-- 規則：
--   - 業師三項：創意 30%、視覺 30%、體驗設計 40%，每項 0～100 整數；沒評是 null，不當成 0 分
--   - 天使投資獎＝有勾「參與評審」的業師，加權總分的平均最高；學期成績只算屬於那堂課的業師
--   - 該場封盤（course.phase = 'closed'）時業師分數一起鎖定；只有被重新開放的業師可以補
--   - 互評：1～5 分三項，組員給的平均換成 60～100；自評不算分
--   - 分數、互評、候選得獎組都不會出現在公開狀態（lab_state）
-- =====================================================================

-- ---------- 資料表 ----------

-- 當天時間與互評期間。test_mode：測試版才有的「情境」按鈕
create table if not exists lab.event (
  id int primary key default 1 check (id = 1),
  wed_start timestamptz,
  thu_start timestamptz,
  slot_min int not null default 20 check (slot_min between 1 and 120),
  break_at timestamptz,
  end_at timestamptz,
  peer_open_at timestamptz,
  peer_close_at timestamptz,
  official_at timestamptz,
  test_mode boolean not null default false
);
-- 中場休息時，電視（大螢幕網址加 ?tv）要不要播 3D 場景；電腦跑不動時在後台關掉，就回到原本的中場畫面
alter table lab.event add column if not exists tv_scene boolean not null default true;
insert into lab.event (id, wed_start, thu_start, peer_open_at, peer_close_at)
values (1, '2027-01-14 13:05+08', '2027-01-14 15:00+08', '2027-01-08 00:00+08', '2027-01-13 00:00+08')
on conflict (id) do nothing;

-- 業師 × 場次：home＝屬於這堂課（學期成績採計）；judging＝這一場參與評審（天使投資獎採計）
create table if not exists lab.judge (
  name_key text not null,
  course text not null check (course in ('wed', 'thu')),
  home boolean not null default false,
  judging boolean not null default true,
  -- 封盤後為了補分數，單獨重新開放
  reopened boolean not null default false,
  primary key (name_key, course)
);

create table if not exists lab.score (
  course text not null check (course in ('wed', 'thu')),
  grp text not null,
  name_key text not null,
  creative int check (creative between 0 and 100),
  visual int check (visual between 0 and 100),
  experience int check (experience between 0 and 100),
  updated_at timestamptz not null default now(),
  primary key (course, grp, name_key)
);
create index if not exists score_judge on lab.score (name_key, course);
-- 每一格最後一次按下去的時間（清掉也算）：斷線後才送到的舊分數，不會蓋掉另一台裝置後來改的
alter table lab.score add column if not exists creative_at timestamptz;
alter table lab.score add column if not exists visual_at timestamptz;
alter table lab.score add column if not exists experience_at timestamptz;

-- 每一次改分都留紀錄（彩排分數清掉時也留一筆 reset）
create table if not exists lab.score_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  course text not null,
  grp text not null,
  name_key text not null,
  item text not null,
  old_value int,
  new_value int
);

-- 互評：草稿和送出分開。只有送出的版本（peer_item、q_role、q_thanks）計分、給業師看
create table if not exists lab.peer_form (
  course text not null check (course in ('wed', 'thu')),
  name_key text not null,
  draft jsonb,
  draft_at timestamptz,
  submitted_at timestamptz,
  q_role text not null default '',
  q_thanks text not null default '',
  -- 助教替這位學生延長的截止時間
  extend_until timestamptz,
  primary key (course, name_key)
);
create table if not exists lab.peer_item (
  course text not null check (course in ('wed', 'thu')),
  rater text not null,
  target text not null,
  join_in int not null check (join_in between 1 and 5),
  discuss int not null check (discuss between 1 and 5),
  deliver int not null check (deliver between 1 and 5),
  note text not null default '',
  primary key (course, rater, target)
);
create index if not exists peer_item_target on lab.peer_item (course, target);

-- 助教調整後的互評成績：系統算的分數不會被改掉
create table if not exists lab.peer_adjust (
  course text not null check (course in ('wed', 'thu')),
  name_key text not null,
  score numeric(5, 2) not null check (score between 0 and 100),
  reason text not null,
  at timestamptz not null default now(),
  primary key (course, name_key)
);

-- 各組資料：簡報、作品、過去作業的連結，和過去回饋的摘要
create table if not exists lab.material (
  id bigserial primary key,
  course text not null check (course in ('wed', 'thu')),
  grp text not null,
  kind text not null check (kind in ('deck', 'work', 'home', 'feedback')),
  title text not null default '',
  url text not null default '',
  body text not null default '',
  pos int not null default 0
);
create index if not exists material_group on lab.material (course, grp, kind, pos);

-- 網站算不出來的分數，由助教貼上
create table if not exists lab.extra_grade (
  course text not null check (course in ('wed', 'thu')),
  name_key text not null,
  attendance numeric(5, 2) check (attendance between 0 and 100),
  homework numeric(5, 2) check (homework between 0 and 100),
  personal numeric(5, 2) check (personal between 0 and 100),
  primary key (course, name_key)
);

-- 1/14 當天的道具擺位：一組一份，同組的人都能填、都能改
create table if not exists lab.placement (
  course text not null check (course in ('wed', 'thu')),
  grp text not null,
  -- 3D 預演頁的擺位代碼（例如 2-0y1p6）；圖打不開、改用文字寫的時候是 null
  code text,
  -- 代碼翻成的文字，一樣道具一行
  lines jsonb not null default '[]'::jsonb,
  place text not null default '',
  own text not null default '',
  note text not null default '',
  by_key text not null,
  by_name text not null,
  updated_at timestamptz not null default now(),
  primary key (course, grp)
);
-- 每存一次留一筆：被組員改掉的內容還找得回來
create table if not exists lab.placement_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  course text not null,
  grp text not null,
  by_key text not null,
  by_name text not null,
  form jsonb not null
);
create index if not exists placement_log_group on lab.placement_log (course, grp, id);
-- 作品名稱和擺位一起填：網站、3D 預演頁、得獎短片都用這一個。還沒決定可以先空著
alter table lab.placement add column if not exists work text not null default '';
-- 各組交過的檔案上看到的名稱：只先帶進那一組的欄位讓他們確認，存了才算
alter table lab.group_info add column if not exists work_hint text not null default '';
-- 還收不收；助教在後台關掉以後，學生只能看
alter table lab.event add column if not exists placement_open boolean not null default true;
-- 截止時間：到了就自動停止收件，助教可以延長。null＝沒有設定
alter table lab.event add column if not exists placement_close_at timestamptz default '2027-01-11 12:00+08';

-- 由分數確認出來的得獎組（手動選獎時是 null）
alter table lab.course add column if not exists angel_confirmed_at timestamptz;

alter table lab.event enable row level security;
alter table lab.judge enable row level security;
alter table lab.score enable row level security;
alter table lab.score_log enable row level security;
alter table lab.peer_form enable row level security;
alter table lab.peer_item enable row level security;
alter table lab.peer_adjust enable row level security;
alter table lab.material enable row level security;
alter table lab.extra_grade enable row level security;
alter table lab.placement enable row level security;
alter table lab.placement_log enable row level security;

-- ---------- 小工具 ----------

create or replace function lab.valid_course(c text) returns boolean
language sql immutable set search_path = '' as $$
  select c is not null and c in ('wed', 'thu')
$$;

create or replace function lab.weighted(creative int, visual int, experience int) returns numeric
language sql immutable set search_path = '' as $$
  -- 任何一項沒評（null）→ 整筆是 null，不會被當成 0 分
  select creative * 0.3 + visual * 0.3 + experience * 0.4
$$;

-- 互評 1～5 分 → 60～100（5→100、4→90、3→80、2→70、1→60）
create or replace function lab.peer_points(avg_score numeric) returns numeric
language sql immutable set search_path = '' as $$
  select 50 + 10 * avg_score
$$;

-- 使用者輸入的文字：去掉控制字元（保留換行、Tab）、前後空白，限制長度
create or replace function lab.clean_text(s text, max_len int) returns text
language sql immutable set search_path = '' as $$
  select left(btrim(regexp_replace(coalesce(s, ''), '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]', '', 'g'), E' \t\r\n\u3000'), max_len)
$$;

-- 作品名稱：一行、最多 30 字；外面自己加的《》拿掉（顯示時會加）
create or replace function lab.clean_work(s text) returns text
language sql immutable set search_path = '' as $$
  select btrim(left(btrim(regexp_replace(btrim(regexp_replace(lab.clean_text(s, 200), '[\s\u3000]+', ' ', 'g')), '^《(.*)》$', '\1')), 30))
$$;

-- 每位業師在兩場都有一列；新業師預設兩場都參與評審（已經封盤的那場不參與）、還沒指定屬於哪堂課
create or replace function lab.ensure_judges() returns void
language sql volatile set search_path = '' as $$
  insert into lab.judge (name_key, course, judging)
  select a.name_key, co.course, co.phase <> 'closed' from lab.account a cross join lab.course co
  where a.role = 'mentor'
  order by a.name_key, co.course
  on conflict do nothing
$$;

-- 分數或參與名單變了：已確認的得獎組作廢，要重新確認（手動選獎不受影響）
create or replace function lab.angel_unconfirm(c text) returns void
language plpgsql volatile set search_path = '' as $$
begin
  update lab.course
     set angel = '[]'::jsonb, angel_confirmed_at = null, angel_revealed = false
   where course = c and angel_confirmed_at is not null;
  if found then perform lab.bump(); end if;
end
$$;

-- 陣列裡的組名換掉；兩組併成一組時只留最前面那一個
create or replace function lab.rename_item(list jsonb, v_from text, v_to text) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(u.g order by u.o), '[]'::jsonb)
  from (select case when e.g = v_from then v_to else e.g end as g, min(e.o) as o
        from jsonb_array_elements_text(list) with ordinality as e(g, o) group by 1) u
$$;

-- 重新匯入名單時改了組名：消失的舊組 → 過半數組員所在的新組（新名單才有的組名）；依上台順序排
create or replace function lab.group_moves(c text, entries jsonb)
returns table (old_grp text, new_grp text)
language sql stable set search_path = '' as $$
  with nw as (select x ->> 'group' as grp, x ->> 'key' as k from jsonb_array_elements(entries) x where x ->> 'course' = c),
  gone as (select distinct r.grp from lab.roster r where r.course = c and r.grp not in (select nw.grp from nw))
  select g.grp, (
    select nw.grp from lab.roster r join nw on nw.k = r.name_key
    where r.course = c and r.grp = g.grp and nw.grp not in (select o.grp from lab.roster o where o.course = c)
    group by nw.grp
    having count(*) * 2 > (select count(*) from lab.roster m where m.course = c and m.grp = g.grp)
    limit 1)
  from gone g
  order by array_position(lab.present_order(c), g.grp)
$$;

create or replace function lab.move_groups(c text, entries jsonb) returns void
language plpgsql volatile set search_path = '' as $$
declare
  m record;
begin
  perform set_config('lab.moving', 'on', true); -- 投資照原本的加權整筆搬，不當成重新下單
  for m in select * from lab.group_moves(c, entries) mv where mv.new_grp is not null loop
    -- 兩個舊組併成一組時，第二組搬不過去就留在原地（不會蓋掉第一組的分數）
    update lab.score s set grp = m.new_grp where s.course = c and s.grp = m.old_grp
       and not exists (select 1 from lab.score o where o.course = c and o.grp = m.new_grp and o.name_key = s.name_key);
    update lab.score_log s set grp = m.new_grp where s.course = c and s.grp = m.old_grp;
    update lab.material t set grp = m.new_grp where t.course = c and t.grp = m.old_grp;
    update lab.placement p set grp = m.new_grp where p.course = c and p.grp = m.old_grp
       and not exists (select 1 from lab.placement o where o.course = c and o.grp = m.new_grp);
    update lab.placement_log l set grp = m.new_grp where l.course = c and l.grp = m.old_grp;
    update lab.group_info g set grp = m.new_grp where g.course = c and g.grp = m.old_grp
       and not exists (select 1 from lab.group_info o where o.course = c and o.grp = m.new_grp);
    insert into lab.alloc as al (course, name_key, grp, amount)
    select a.course, a.name_key, m.new_grp, a.amount from lab.alloc a where a.course = c and a.grp = m.old_grp
    on conflict on constraint alloc_pkey do update set amount = al.amount + excluded.amount;
    delete from lab.alloc a where a.course = c and a.grp = m.old_grp;
    update lab.lot lt set grp = m.new_grp where lt.course = c and lt.grp = m.old_grp;
    update lab.history h
       set totals = (h.totals - m.old_grp)
                    || jsonb_build_object(m.new_grp, (h.totals ->> m.old_grp)::numeric + coalesce((h.totals ->> m.new_grp)::numeric, 0))
     where h.course = c and h.totals ? m.old_grp;
    -- 台上的組、報告過的紀錄、手動選的得獎組、上台順序
    update lab.course co
       set presenting = case when co.presenting = m.old_grp then m.new_grp else co.presenting end,
           presented = case when co.presented ? m.old_grp
                            then jsonb_build_object(m.new_grp, co.presented -> m.old_grp) || (co.presented - m.old_grp)
                            else co.presented end,
           angel = lab.rename_item(co.angel, m.old_grp, m.new_grp),
           present_order = lab.rename_item(co.present_order, m.old_grp, m.new_grp)
     where co.course = c;
  end loop;
  perform set_config('lab.moving', 'off', true);
end
$$;

-- 名單上的一位學生改名：帳號、密碼、登入、投資、互評、成績都跟著搬（兩堂課一起）。
-- 新名字剛好已經有別的帳號時（例如先被建成助理），以名單上的帳號為準；只有那個帳號投過的場次，投資留著
create or replace function lab.rename_student(k_old text, k_new text, new_name text) returns void
language plpgsql volatile set search_path = '' as $$
declare
  r record;
begin
  -- 同組的人（包含自己）還沒送出的草稿是用姓名記的
  for r in select ro.course, ro.name from lab.roster ro where ro.name_key = k_old loop
    update lab.peer_form f
       set draft = f.draft
         || jsonb_build_object('scores', (f.draft -> 'scores') - r.name || jsonb_build_object(new_name, f.draft -> 'scores' -> r.name))
         || case when f.draft -> 'notes' ? r.name
                 then jsonb_build_object('notes', (f.draft -> 'notes') - r.name || jsonb_build_object(new_name, f.draft -> 'notes' -> r.name))
                 else '{}'::jsonb end
     where f.course = r.course and f.draft -> 'scores' ? r.name;
  end loop;

  delete from lab.session s where s.name_key = k_new;
  delete from lab.judge j where j.name_key = k_new;
  delete from lab.account a where a.name_key = k_new;
  delete from lab.alloc a where a.name_key = k_new and exists (select 1 from lab.alloc o where o.name_key = k_old and o.course = a.course);
  delete from lab.presence n where n.name_key = k_new and exists (select 1 from lab.presence o where o.name_key = k_old and o.course = n.course);
  delete from lab.peer_form n where n.name_key = k_new and exists (select 1 from lab.peer_form o where o.name_key = k_old and o.course = n.course);
  delete from lab.peer_adjust n where n.name_key = k_new and exists (select 1 from lab.peer_adjust o where o.name_key = k_old and o.course = n.course);
  delete from lab.extra_grade n where n.name_key = k_new and exists (select 1 from lab.extra_grade o where o.name_key = k_old and o.course = n.course);
  delete from lab.peer_item n where n.rater = k_new and exists (select 1 from lab.peer_item o where o.rater = k_old and o.course = n.course);
  delete from lab.peer_item n where n.target = k_new
     and exists (select 1 from lab.peer_item o where o.target = k_old and o.course = n.course and o.rater = n.rater);

  perform set_config('lab.moving', 'on', true);
  update lab.alloc a set name_key = k_new where a.name_key = k_old;
  update lab.lot lt set name_key = k_new where lt.name_key = k_old;
  perform set_config('lab.moving', 'off', true);
  update lab.roster ro set name_key = k_new, name = new_name where ro.name_key = k_old;
  update lab.account a set name_key = k_new, name = new_name where a.name_key = k_old;
  update lab.session s set name_key = k_new where s.name_key = k_old;
  update lab.presence p set name_key = k_new where p.name_key = k_old;
  update lab.peer_form f set name_key = k_new where f.name_key = k_old;
  update lab.peer_adjust a set name_key = k_new where a.name_key = k_old;
  update lab.extra_grade g set name_key = k_new where g.name_key = k_old;
  update lab.placement p set by_key = k_new, by_name = new_name where p.by_key = k_old;
  update lab.placement_log l set by_key = k_new, by_name = new_name where l.by_key = k_old;
  update lab.peer_item i
     set rater = case when i.rater = k_old then k_new else i.rater end,
         target = case when i.target = k_old then k_new else i.target end
   where k_old in (i.rater, i.target);
end
$$;

-- 匯入名單前要讓助教先看到的事（不擋匯入）。entries 是新名單；cmp 相同，但改名的人 key 用現在的；renames 是這次有寫的改名
create or replace function lab.roster_warnings(v_courses text[], entries jsonb, cmp jsonb, renames jsonb) returns text[]
language plpgsql stable set search_path = '' as $$
declare
  res text[] := '{}';
  c text;
  g record;
  t text;
begin
  foreach c in array v_courses loop
    -- 少了的人：同一組剛好少一個、多一個從來沒看過的，多半是改名
    for g in
      with mv as (select * from lab.group_moves(c, cmp)),
      nw as (select x ->> 'key' as k, x ->> 'name' as name, x ->> 'group' as grp from jsonb_array_elements(cmp) x where x ->> 'course' = c),
      old as (select r.name_key as k, r.name, coalesce(mv.new_grp, r.grp) as grp from lab.roster r left join mv on mv.old_grp = r.grp where r.course = c),
      gone as (select old.*, count(*) over (partition by old.grp) as n from old where not exists (select 1 from nw where nw.k = old.k)),
      came as (select nw.*, count(*) over (partition by nw.grp) as n from nw where not exists (select 1 from old where old.k = nw.k)),
      pair as (select gone.*, (select came.name from came where came.grp = gone.grp and came.n = 1 and gone.n = 1
                                  and not exists (select 1 from lab.roster r where r.name_key = came.k)) as new_name from gone)
      -- 改名是兩堂課一起改：看兩堂的資料，同一個人才不會提醒兩次
      select gone.name, gone.new_name,
             concat_ws('、',
               case when exists (select 1 from lab.peer_item i where (i.course = c or gone.new_name is not null) and gone.k in (i.rater, i.target)) then '互評' end,
               case when exists (select 1 from lab.extra_grade x where (x.course = c or gone.new_name is not null) and x.name_key = gone.k) then '個人成績' end,
               case when exists (select 1 from lab.peer_adjust x where (x.course = c or gone.new_name is not null) and x.name_key = gone.k) then '調整過的分數' end) as had,
             exists (select 1 from lab.account a where a.name_key = gone.k and a.pw_hash is not null) as has_pw
      from pair gone order by (select came.k from came where came.grp = gone.grp limit 1) is null, gone.grp collate "C", gone.name collate "C"
    loop
      t := case
        when g.new_name is not null and g.had <> '' then
          format('「%1$s」已經有%2$s，改名後對不上。和「%3$s」是同一個人的話，姓名寫成「%1$s→%3$s」再匯入，資料會一起搬過去', g.name, g.had, g.new_name)
        when g.new_name is not null and g.has_pw then
          format('「%1$s」換成了「%2$s」。是同一個人的話，姓名寫成「%1$s→%2$s」再匯入，密碼才會一起搬過去', g.name, g.new_name)
        when g.had <> '' then format('%s的新名單沒有「%s」，他的%s不會採計', lab.course_label(c), g.name, g.had) end;
      if t is not null and not (t = any (res)) then res := res || t; end if;
    end loop;
    -- 換組的人：原本的組員互評不算了
    res := res || array(
      select format('「%s」換到「%s」，之前送出的互評要重填', x ->> 'name', x ->> 'group')
      from jsonb_array_elements(cmp) with ordinality as e(x, o)
      join lab.roster r on r.course = c and r.name_key = x ->> 'key'
      join lab.peer_form f on f.course = c and f.name_key = r.name_key and f.submitted_at is not null
      left join lab.group_moves(c, cmp) mv on mv.old_grp = r.grp
      where x ->> 'course' = c and x ->> 'group' <> coalesce(mv.new_grp, r.grp) order by e.o);
    -- 兩組併成一組
    res := res || array(
      select format('「%s」併成「%s」，同一位業師的分數只留「%s」的', array_to_string(m.olds, '」和「'), m.new_grp, m.olds[1])
      from (select mv.new_grp, array_agg(mv.old_grp order by mv.o) as olds
            from lab.group_moves(c, cmp) with ordinality as mv(old_grp, new_grp, o)
            where mv.new_grp is not null and exists (select 1 from lab.score s where s.course = c and s.grp = mv.old_grp
                                                       and num_nonnulls(s.creative, s.visual, s.experience) > 0)
            group by mv.new_grp having count(*) > 1) m);
    -- 填好的道具擺位：跟不到新的組（組名和組員一起改了一半以上、整組拿掉），或兩組併成一組只能留一份
    res := res || array(
      select case when m.new_grp is null then format('「%s」填好的道具擺位不會帶到新名單', m.olds[1])
                  else format('「%s」併成「%s」，道具擺位只留「%s」的', array_to_string(m.olds, '」和「'), m.new_grp, m.olds[1]) end
      from (select mv.new_grp, array_agg(mv.old_grp order by mv.o) as olds, min(mv.o) as o
            from lab.group_moves(c, cmp) with ordinality as mv(old_grp, new_grp, o)
            join lab.placement p on p.course = c and p.grp = mv.old_grp
            group by mv.new_grp, case when mv.new_grp is null then mv.old_grp end
            having mv.new_grp is null or count(*) > 1) m
      order by m.o);
  end loop;
  -- 和業師、老師、助理、來賓同名：匯入後變成學生（見 ensure_student_accounts）
  res := res || array(
    select distinct case a.role when 'mentor' then format('「%s」是業師，匯入後會變成學生，不能再評分，也要重新設定密碼', a.name)
                                else format('「%s」已經有%s帳號，匯入後會變成學生，要重新設定密碼', a.name, lab.role_label(a.role)) end
    from jsonb_array_elements(entries) x join lab.account a on a.name_key = x ->> 'key'
    where a.role = 'mentor' or (a.role <> 'student' and not renames ? (x ->> 'key')));
  if array_length(res, 1) > 30 then res := res[1:30] || format('另外還有 %s 項', array_length(res, 1) - 30); end if;
  return res;
end
$$;

-- 道具擺位還收不收：助教沒有關掉，也還沒到截止時間
create or replace function lab.placement_is_open() returns boolean
language sql stable set search_path = '' as $$
  select e.placement_open and (e.placement_close_at is null or now() < e.placement_close_at) from lab.event e where e.id = 1
$$;

-- 公開的當天時間（沒有任何分數或互評內容）
create or replace function lab.public_event() returns jsonb
language plpgsql stable set search_path = '' as $$
begin
  return (
    select jsonb_build_object(
      'slotMin', e.slot_min,
      'startAt', jsonb_build_object('wed', lab.ms(e.wed_start), 'thu', lab.ms(e.thu_start)),
      'breakAt', lab.ms(coalesce(e.break_at,
        e.wed_start + make_interval(mins => e.slot_min * coalesce(array_length(lab.groups('wed'), 1), 0)))),
      'endAt', lab.ms(coalesce(e.end_at,
        e.thu_start + make_interval(mins => e.slot_min * coalesce(array_length(lab.groups('thu'), 1), 0)))),
      'orders', jsonb_build_object('wed', to_jsonb(lab.present_order('wed')), 'thu', to_jsonb(lab.present_order('thu'))),
      'peerOpenAt', lab.ms(e.peer_open_at),
      'peerCloseAt', lab.ms(e.peer_close_at),
      'placementOpen', lab.placement_is_open(),
      'placementCloseAt', lab.ms(e.placement_close_at),
      -- 最後一次有人存擺位的時間：變了就重新問自己那一組的內容
      'placementAt', coalesce((select lab.ms(max(p.updated_at)) from lab.placement p), 0),
      'tvScene', e.tv_scene,
      -- 3D 場景的更新時間；關掉或還沒放上去是 null
      'tvPage', case when e.tv_scene then (select lab.ms(sp.updated_at) from lab.site_page sp where sp.id = 'tv') end,
      'test', e.test_mode)
    from lab.event e where e.id = 1
  );
end
$$;

-- ---------- 業師評分 ----------

create or replace function lab.score_json(s lab.score) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('creative', s.creative, 'visual', s.visual, 'experience', s.experience,
                            'total', lab.weighted(s.creative, s.visual, s.experience), 'at', lab.ms(s.updated_at))
$$;

-- 現在是哪一輪評分：正式評分開始的毫秒；還在彩排是 0
create or replace function lab.score_round() returns bigint
language sql stable set search_path = '' as $$
  select coalesce(lab.ms(e.official_at), 0) from lab.event e where e.id = 1
$$;

create or replace function lab.judge_state(k text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'name', (select a.name from lab.account a where a.name_key = k),
    'round', lab.score_round(),
    'courses', (
      select jsonb_object_agg(co.course, jsonb_build_object(
        'course', co.course,
        'home', coalesce(j.home, false),
        'judging', coalesce(j.judging, false),
        'reopened', coalesce(j.reopened, false),
        'canEdit', coalesce(j.judging, false) and (co.phase <> 'closed' or coalesce(j.reopened, false)),
        'order', to_jsonb(lab.present_order(co.course)),
        'scores', coalesce((
          select jsonb_object_agg(s.grp, lab.score_json(s))
          from lab.score s where s.course = co.course and s.name_key = k), '{}'::jsonb)))
      from lab.course co left join lab.judge j on j.course = co.course and j.name_key = k))
$$;

create or replace function public.lab_judge(token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
begin
  if v_key is null then return lab.err('bad_session', '請重新登入'); end if;
  if lab.role_of(v_key) <> 'mentor' then return lab.err('forbidden', '只有業師可以評分'); end if;
  perform lab.expire_due('wed');
  perform lab.expire_due('thu');
  return lab.judge_state(v_key);
end
$$;

-- 存一項分數（每按一次存一次）。value 是 null 表示清掉這一項。
-- at＝按下去的時間（伺服器時間，毫秒）：這一格後來又改過（別台裝置）就不存，回傳現在的分數和 stale
-- round＝按的時候是哪一輪（lab_judge 給的）：彩排時沒送出去的分數，不會混進正式評分
drop function if exists public.lab_judge_save(text, text, text, text, numeric);
create or replace function public.lab_judge_save(token text, course text, grp text, item text, value numeric default null,
                                                 at numeric default null, round numeric default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
  v_course text := course;
  v_grp text := grp;
  v_item text := item;
  v_value numeric := value;
  v_press numeric := $6;
  v_round numeric := $7;
  v_at timestamptz;
  v_last timestamptz;
  v_phase text;
  v_confirmed timestamptz;
  j lab.judge;
  old lab.score;
  s lab.score;
  v_old int;
begin
  if v_key is null then return lab.err('bad_session', '請重新登入'); end if;
  if lab.role_of(v_key) <> 'mentor' then return lab.err('forbidden', '只有業師可以評分'); end if;
  if not lab.valid_course(v_course) then return lab.err('bad_course', '場次錯誤'); end if;
  if v_item is null or v_item not in ('creative', 'visual', 'experience') then return lab.err('bad_item', '沒有這個評分項目'); end if;
  if v_value is not null and (v_value < 0 or v_value > 100 or v_value <> trunc(v_value)) then
    return lab.err('bad_value', '分數要是 0 到 100 的整數');
  end if;
  perform lab.expire_due(v_course);
  -- 鎖住場次：封盤和存分數不會同時發生（封盤要更新這一列）；業師之間互不等待。
  -- 封盤後的補分可能要讓得獎組作廢（會更新場次），一開始就用排他鎖，才不會兩個人互等
  select co.phase into v_phase from lab.course co where co.course = v_course;
  if v_phase <> 'closed' then
    select co.phase, co.angel_confirmed_at into v_phase, v_confirmed from lab.course co where co.course = v_course for share;
  else
    select co.phase, co.angel_confirmed_at into v_phase, v_confirmed from lab.course co where co.course = v_course for update;
  end if;
  if v_round is not null and v_round <> lab.score_round() then
    return lab.err('old_round', '這是彩排時的分數，沒有存進正式評分');
  end if;
  select * into j from lab.judge ju where ju.name_key = v_key and ju.course = v_course;
  if not coalesce(j.judging, false) then return lab.err('not_judging', '這一場沒有請你評分，有問題請找助教'); end if;
  if v_phase = 'closed' and not j.reopened then return lab.err('locked', '已封盤，分數鎖定了'); end if;
  if v_grp is null or not (v_grp = any (lab.groups(v_course))) then return lab.err('unknown_group', '沒有這個組別'); end if;

  insert into lab.score as sc (course, grp, name_key) values (v_course, v_grp, v_key) on conflict do nothing;
  select * into old from lab.score sc where sc.course = v_course and sc.grp = v_grp and sc.name_key = v_key for update;
  v_old := case v_item when 'creative' then old.creative when 'visual' then old.visual else old.experience end;
  v_last := case v_item when 'creative' then old.creative_at when 'visual' then old.visual_at else old.experience_at end;
  -- 裝置的時鐘快了一點（比現在還晚）、或沒有給：當成現在
  v_at := clock_timestamp();
  if v_press between 0 and 4102444800000 then v_at := least(v_at, to_timestamp(v_press / 1000.0)); end if;
  if v_at < v_last then
    return jsonb_build_object('course', v_course, 'group', v_grp, 'score', lab.score_json(old), 'stale', true);
  end if;
  update lab.score sc
     set creative = case when v_item = 'creative' then v_value::int else sc.creative end,
         visual = case when v_item = 'visual' then v_value::int else sc.visual end,
         experience = case when v_item = 'experience' then v_value::int else sc.experience end,
         creative_at = case when v_item = 'creative' then v_at else sc.creative_at end,
         visual_at = case when v_item = 'visual' then v_at else sc.visual_at end,
         experience_at = case when v_item = 'experience' then v_at else sc.experience_at end,
         updated_at = case when v_old is distinct from v_value::int then clock_timestamp() else sc.updated_at end
   where sc.course = v_course and sc.grp = v_grp and sc.name_key = v_key
  returning * into s;
  if v_old is distinct from v_value::int then
    insert into lab.score_log (course, grp, name_key, item, old_value, new_value)
    values (v_course, v_grp, v_key, v_item, v_old, v_value::int);
    if v_confirmed is not null then perform lab.angel_unconfirm(v_course); end if;
  end if;
  return jsonb_build_object('course', v_course, 'group', v_grp, 'score', lab.score_json(s));
end
$$;

-- ---------- 互評 ----------

-- 這位學生的互評截止時間（助教可以單獨延長）與現在能不能填
create or replace function lab.peer_deadline(c text, k text) returns timestamptz
language sql stable set search_path = '' as $$
  select greatest(e.peer_close_at, (select f.extend_until from lab.peer_form f where f.course = c and f.name_key = k))
  from lab.event e where e.id = 1
$$;

create or replace function lab.peer_can_edit(c text, k text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select now() >= e.peer_open_at from lab.event e where e.id = 1), false)
     and coalesce(now() < lab.peer_deadline(c, k), false)
$$;

create or replace function lab.peer_state(k text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'openAt', lab.ms(e.peer_open_at),
    'closeAt', lab.ms(e.peer_close_at),
    'now', lab.ms(now()),
    'courses', coalesce((
      select jsonb_agg(jsonb_build_object(
        'course', me.course,
        'group', me.grp,
        -- 只有跨域（週四）計入學期成績
        'counted', me.course = 'thu',
        'members', (select jsonb_agg(jsonb_build_object('name', r.name, 'self', r.name_key = k)
                                     order by (r.name_key = k) desc, r.name collate "C")
                    from lab.roster r where r.course = me.course and r.grp = me.grp),
        'canEdit', lab.peer_can_edit(me.course, k),
        'closeAt', lab.ms(lab.peer_deadline(me.course, k)),
        'extended', f.extend_until is not null and f.extend_until > e.peer_close_at,
        'draft', f.draft,
        'draftAt', lab.ms(f.draft_at),
        'submittedAt', lab.ms(f.submitted_at),
        'submitted', case when f.submitted_at is not null then jsonb_build_object(
          'scores', coalesce((select jsonb_object_agg(r.name, jsonb_build_array(i.join_in, i.discuss, i.deliver))
                              from lab.peer_item i join lab.roster r on r.course = i.course and r.name_key = i.target
                              where i.course = me.course and i.rater = k), '{}'::jsonb),
          'notes', coalesce((select jsonb_object_agg(r.name, i.note)
                             from lab.peer_item i join lab.roster r on r.course = i.course and r.name_key = i.target
                             where i.course = me.course and i.rater = k and i.target <> k), '{}'::jsonb),
          'role', f.q_role, 'thanks', f.q_thanks) end)
        order by me.course desc)
      from lab.roster me left join lab.peer_form f on f.course = me.course and f.name_key = me.name_key
      where me.name_key = k), '[]'::jsonb))
  from lab.event e where e.id = 1
$$;

create or replace function public.lab_peer(token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
begin
  if v_key is null then return lab.err('bad_session', '請重新登入'); end if;
  if lab.role_of(v_key) <> 'student' then return lab.err('forbidden', '只有學生要填互評'); end if;
  return lab.peer_state(v_key);
end
$$;

-- 把前端送來的表單整理成固定的樣子：只留同組的人、三個 1～5 的整數、限制長度
create or replace function lab.peer_clean(c text, k text, form jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_scores jsonb := '{}'::jsonb;
  v_notes jsonb := '{}'::jsonb;
  m record;
  v_arr jsonb;
  v_row jsonb;
  v jsonb;
  i int;
begin
  for m in
    select r.name, r.name_key from lab.roster r
    where r.course = c and r.grp = (select me.grp from lab.roster me where me.course = c and me.name_key = k)
  loop
    v_arr := form -> 'scores' -> m.name;
    v_row := '[]'::jsonb;
    for i in 0..2 loop
      v := case when jsonb_typeof(v_arr) = 'array' then v_arr -> i end;
      if jsonb_typeof(v) = 'number' and (v #>> '{}') in ('1', '2', '3', '4', '5') then v_row := v_row || jsonb_build_array(v);
      else v_row := v_row || '[null]'::jsonb; end if;
    end loop;
    v_scores := v_scores || jsonb_build_object(m.name, v_row);
    if m.name_key <> k then
      v_notes := v_notes || jsonb_build_object(m.name,
        case when jsonb_typeof(form -> 'notes' -> m.name) = 'string' then left(form -> 'notes' ->> m.name, 1000) else '' end);
    end if;
  end loop;
  return jsonb_build_object('scores', v_scores, 'notes', v_notes,
    'role', case when jsonb_typeof(form -> 'role') = 'string' then left(form ->> 'role', 1000) else '' end,
    'thanks', case when jsonb_typeof(form -> 'thanks') = 'string' then left(form ->> 'thanks', 1000) else '' end);
end
$$;

-- 送草稿、送出前共同的檢查；沒問題回傳 null
create or replace function lab.peer_check(k text, c text, form jsonb) returns jsonb
language plpgsql stable set search_path = '' as $$
begin
  if k is null then return lab.err('bad_session', '請重新登入'); end if;
  if lab.role_of(k) <> 'student' then return lab.err('forbidden', '只有學生要填互評'); end if;
  if not lab.valid_course(c) then return lab.err('bad_course', '場次錯誤'); end if;
  if not exists (select 1 from lab.roster r where r.course = c and r.name_key = k) then
    return lab.err('not_in_course', '你不在這堂課的名單上');
  end if;
  if form is null or jsonb_typeof(form) <> 'object' or length(form::text) > 60000 then
    return lab.err('bad_form', '內容格式錯誤或太長');
  end if;
  if not lab.peer_can_edit(c, k) then
    return lab.err('peer_closed', case when now() < (select e.peer_open_at from lab.event e where e.id = 1)
                                       then '互評還沒開放' else '互評已經截止，需要補填請找助教' end);
  end if;
  return null;
end
$$;

-- 存草稿。base＝這台裝置最後看到的 draftAt、submittedAt 比較晚的那個（都沒有是 0）：
-- 伺服器上有比它新的內容（別台裝置寫的）就不存，回傳 conflict 和現在的樣子，讓前端合併後再存
drop function if exists public.lab_peer_draft(text, text, jsonb);
create or replace function public.lab_peer_draft(token text, course text, form jsonb, base numeric default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
  v_course text := course;
  v_base numeric := base;
  v_err jsonb := lab.peer_check(v_key, course, form);
  v_at timestamptz;
begin
  if v_err is not null then return v_err; end if;
  if v_base is not null then
    -- 先有一列才鎖得住：兩台裝置同時存第一次草稿時，後到的那台也會知道有衝突
    insert into lab.peer_form as f (course, name_key) values (v_course, v_key) on conflict do nothing;
    if (select lab.ms(greatest(f.draft_at, f.submitted_at)) from lab.peer_form f
        where f.course = v_course and f.name_key = v_key for update) > v_base then
      return jsonb_build_object('conflict', true, 'state', lab.peer_state(v_key));
    end if;
  end if;
  v_at := clock_timestamp();
  insert into lab.peer_form as f (course, name_key, draft, draft_at)
  values (v_course, v_key, lab.peer_clean(v_course, v_key, form), v_at)
  on conflict on constraint peer_form_pkey do update set draft = excluded.draft, draft_at = excluded.draft_at;
  return jsonb_build_object('course', v_course, 'draftAt', lab.ms(v_at));
end
$$;

create or replace function public.lab_peer_submit(token text, course text, form jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
  v_course text := course;
  v_err jsonb := lab.peer_check(v_key, course, form);
  v_form jsonb;
  m record;
  v_row jsonb;
  v_note text;
  v_missing text[] := '{}';
begin
  if v_err is not null then return v_err; end if;
  v_form := lab.peer_clean(v_course, v_key, form);
  for m in
    select r.name, r.name_key from lab.roster r
    where r.course = v_course and r.grp = (select me.grp from lab.roster me where me.course = v_course and me.name_key = v_key)
    order by r.name collate "C"
  loop
    if v_form -> 'scores' -> m.name @> '[null]'::jsonb then v_missing := v_missing || format('%s的三項評分', m.name); end if;
    if m.name_key <> v_key and lab.clean_text(v_form -> 'notes' ->> m.name, 1000) = '' then
      v_missing := v_missing || format('對%s的印象', m.name);
    end if;
  end loop;
  if lab.clean_text(v_form ->> 'role', 1000) = '' then v_missing := v_missing || '你主要負責什麼'::text; end if;
  if lab.clean_text(v_form ->> 'thanks', 1000) = '' then v_missing := v_missing || '最想感謝或最想改善的一件事'::text; end if;
  if array_length(v_missing, 1) > 0 then
    return lab.err('incomplete', '還沒填完：' || array_to_string(v_missing[1:4], '、')
                                 || case when array_length(v_missing, 1) > 4 then format('等 %s 項', array_length(v_missing, 1)) else '' end);
  end if;

  insert into lab.peer_form as f (course, name_key, draft, draft_at, submitted_at, q_role, q_thanks)
  values (v_course, v_key, null, null, clock_timestamp(), lab.clean_text(v_form ->> 'role', 1000), lab.clean_text(v_form ->> 'thanks', 1000))
  on conflict on constraint peer_form_pkey do update
    set draft = null, draft_at = null, submitted_at = excluded.submitted_at, q_role = excluded.q_role, q_thanks = excluded.q_thanks;
  delete from lab.peer_item i where i.course = v_course and i.rater = v_key;
  insert into lab.peer_item (course, rater, target, join_in, discuss, deliver, note)
  select v_course, v_key, r.name_key,
         (v_form -> 'scores' -> r.name ->> 0)::int, (v_form -> 'scores' -> r.name ->> 1)::int, (v_form -> 'scores' -> r.name ->> 2)::int,
         case when r.name_key = v_key then '' else lab.clean_text(v_form -> 'notes' ->> r.name, 1000) end
  from lab.roster r
  where r.course = v_course and r.grp = (select me.grp from lab.roster me where me.course = v_course and me.name_key = v_key);
  return lab.peer_state(v_key);
end
$$;

-- 有效的互評：評分的人和被評的人現在還在同一組
create or replace function lab.peer_valid(c text)
returns table (rater text, target text, grp text, join_in int, discuss int, deliver int, note text)
language sql stable set search_path = '' as $$
  select i.rater, i.target, rt.grp, i.join_in, i.discuss, i.deliver, i.note
  from lab.peer_item i
  join lab.roster rr on rr.course = i.course and rr.name_key = i.rater
  join lab.roster rt on rt.course = i.course and rt.name_key = i.target and rt.grp = rr.grp
  where i.course = c
$$;

-- 每位學生的互評成績：系統分（組員平均，不含自評）、助教調整後、最後採用
create or replace function lab.peer_grades(c text)
returns table (name_key text, name text, grp text, submitted_at timestamptz, draft_at timestamptz, extend_until timestamptz,
               raters int, mates int, avg_join numeric, avg_discuss numeric, avg_deliver numeric,
               self_join int, self_discuss int, self_deliver int, score numeric, adjusted numeric, reason text)
language sql stable set search_path = '' as $$
  with v as (select * from lab.peer_valid(c)),
  a as (select v.target, count(*)::int as n, avg(v.join_in) as j, avg(v.discuss) as d, avg(v.deliver) as l
        from v where v.rater <> v.target group by v.target)
  select r.name_key, r.name, r.grp, f.submitted_at, f.draft_at, f.extend_until,
         coalesce(a.n, 0),
         (select count(*)::int - 1 from lab.roster m where m.course = c and m.grp = r.grp),
         a.j, a.d, a.l, s.join_in, s.discuss, s.deliver,
         lab.peer_points((a.j + a.d + a.l) / 3), adj.score, adj.reason
  from lab.roster r
  left join a on a.target = r.name_key
  left join v s on s.target = r.name_key and s.rater = r.name_key
  left join lab.peer_form f on f.course = c and f.name_key = r.name_key
  left join lab.peer_adjust adj on adj.course = c and adj.name_key = r.name_key
  where r.course = c
$$;

-- 業師看某一組：組員互評的整理（不寫是誰寫的）和這組的資料
create or replace function public.lab_judge_group(token text, course text, grp text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
  v_course text := course;
  v_grp text := grp;
begin
  if v_key is null then return lab.err('bad_session', '請重新登入'); end if;
  if lab.role_of(v_key) <> 'mentor' then return lab.err('forbidden', '只有業師可以看'); end if;
  if not lab.valid_course(v_course) then return lab.err('bad_course', '場次錯誤'); end if;
  if v_grp is null or not (v_grp = any (lab.groups(v_course))) then return lab.err('unknown_group', '沒有這個組別'); end if;
  return jsonb_build_object(
    'course', v_course,
    'group', v_grp,
    'counted', v_course = 'thu',
    'members', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'name', g.name,
        'submitted', g.submitted_at is not null,
        'raters', g.raters, 'mates', g.mates,
        'peer', case when g.raters > 0 then jsonb_build_array(round(g.avg_join, 1), round(g.avg_discuss, 1), round(g.avg_deliver, 1)) end,
        'self', case when g.self_join is not null then jsonb_build_array(g.self_join, g.self_discuss, g.self_deliver) end,
        'role', coalesce((select f.q_role from lab.peer_form f where f.course = v_course and f.name_key = g.name_key and f.submitted_at is not null), ''),
        -- 印象依內容的雜湊排序：看不出和組員名單的順序有什麼關係
        'notes', (select coalesce(jsonb_agg(v.note order by md5(v.note || v.target)), '[]'::jsonb)
                  from lab.peer_valid(v_course) v where v.target = g.name_key and v.rater <> v.target and v.note <> ''))
        order by g.name collate "C"), '[]'::jsonb)
      from lab.peer_grades(v_course) g where g.grp = v_grp),
    'thanks', (
      select coalesce(jsonb_agg(f.q_thanks order by md5(f.q_thanks || v_grp)), '[]'::jsonb)
      from lab.peer_form f join lab.roster r on r.course = f.course and r.name_key = f.name_key
      where f.course = v_course and r.grp = v_grp and f.submitted_at is not null and f.q_thanks <> ''),
    'materials', lab.materials(v_course, v_grp));
end
$$;

create or replace function lab.materials(c text, g text) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'title', m.title, 'url', m.url, 'body', m.body)
                            order by m.kind, m.pos, m.id), '[]'::jsonb)
  from lab.material m where m.course = c and m.grp = g
$$;

-- ---------- 助教後台：評分 ----------

-- 各組的兩種平均。天使投資獎：這一場參與評審的業師；學期成績：其中屬於這堂課的業師
create or replace function lab.group_scores(c text)
returns table (grp text, ord bigint, angel_avg numeric, angel_n int, sem_avg numeric, sem_n int)
language sql stable set search_path = '' as $$
  select u.grp, u.ord,
         avg(t.total) filter (where j.judging),
         (count(t.total) filter (where j.judging))::int,
         avg(t.total) filter (where j.judging and j.home),
         (count(t.total) filter (where j.judging and j.home))::int
  from unnest(lab.present_order(c)) with ordinality as u(grp, ord)
  left join lateral (
    select s.name_key, lab.weighted(s.creative, s.visual, s.experience) as total
    from lab.score s join lab.account a on a.name_key = s.name_key and a.role = 'mentor'
    where s.course = c and s.grp = u.grp) t on true
  left join lab.judge j on j.course = c and j.name_key = t.name_key
  group by u.grp, u.ord
$$;

-- 還沒評完的業師（只列參與評審的）
create or replace function lab.score_missing(c text) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'groups', x.groups, 'items', x.items) order by x.name collate "C"), '[]'::jsonb)
  from (
    select a.name, jsonb_agg(u.grp order by u.ord) as groups,
           sum(num_nulls(s.creative, s.visual, s.experience))::int as items
    from lab.judge j
    join lab.account a on a.name_key = j.name_key and a.role = 'mentor'
    cross join unnest(lab.present_order(c)) with ordinality as u(grp, ord)
    left join lab.score s on s.course = c and s.grp = u.grp and s.name_key = j.name_key
    where j.course = c and j.judging and num_nulls(s.creative, s.visual, s.experience) > 0
    group by a.name) x
$$;

-- 目前最高分的組（平均到小數第 2 位相同算同分）
create or replace function lab.score_leaders(c text) returns text[]
language sql stable set search_path = '' as $$
  select coalesce(array_agg(g.grp order by g.ord), '{}')
  from lab.group_scores(c) g
  where round(g.angel_avg, 2) = (select max(round(m.angel_avg, 2)) from lab.group_scores(c) m)
$$;

create or replace function lab.admin_scoring() returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_courses jsonb := '{}'::jsonb;
  c text;
  cs lab.course;
  v_missing jsonb;
  v_judges int;
begin
  foreach c in array array['wed', 'thu'] loop
    select * into cs from lab.course co where co.course = c;
    v_missing := lab.score_missing(c);
    select count(*) into v_judges from lab.judge j join lab.account a on a.name_key = j.name_key and a.role = 'mentor'
     where j.course = c and j.judging;
    v_courses := v_courses || jsonb_build_object(c, jsonb_build_object(
      'phase', cs.phase,
      'judges', v_judges,
      'groups', (select coalesce(jsonb_agg(jsonb_build_object(
                   'group', g.grp, 'angelAvg', g.angel_avg, 'angelN', g.angel_n, 'semAvg', g.sem_avg, 'semN', g.sem_n,
                   'cells', (select coalesce(jsonb_object_agg(a.name, lab.score_json(s)), '{}'::jsonb)
                             from lab.score s join lab.account a on a.name_key = s.name_key and a.role = 'mentor'
                             where s.course = c and s.grp = g.grp))
                   order by g.ord), '[]'::jsonb)
                 from lab.group_scores(c) g),
      'missing', v_missing,
      'leaders', to_jsonb(lab.score_leaders(c)),
      'canConfirm', cs.phase = 'closed' and jsonb_array_length(v_missing) = 0 and v_judges > 0,
      'angel', cs.angel,
      'confirmedAt', lab.ms(cs.angel_confirmed_at)));
  end loop;
  return jsonb_build_object(
    'now', lab.ms(now()),
    'officialAt', (select lab.ms(e.official_at) from lab.event e where e.id = 1),
    -- 還沒開始正式評分時已經有幾筆（彩排留下的，開始時會清掉）
    'rehearsal', case when lab.score_round() = 0 then
                   (select count(*) from lab.score s where num_nonnulls(s.creative, s.visual, s.experience) > 0) else 0 end,
    'judges', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'name', a.name,
        'hasPassword', a.pw_hash is not null,
        'loggedIn', a.login_at is not null,
        'courses', (select jsonb_object_agg(j.course, jsonb_build_object(
                      'home', j.home, 'judging', j.judging, 'reopened', j.reopened,
                      'done', (select count(*) from lab.score s where s.course = j.course and s.name_key = j.name_key
                               and s.grp = any (lab.groups(j.course))
                               and num_nulls(s.creative, s.visual, s.experience) = 0)))
                    from lab.judge j where j.name_key = a.name_key))
        order by a.name collate "C"), '[]'::jsonb)
      from lab.account a where a.role = 'mentor'),
    'courses', v_courses);
end
$$;

create or replace function public.lab_admin_scoring(pw text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  perform lab.expire_due('wed');
  perform lab.expire_due('thu');
  perform lab.ensure_judges();
  return lab.admin_scoring();
end
$$;

-- 業師名單：新增或修改一位。password 空白：新業師自動產生一組，舊業師不變。
-- 回傳的 password 只在這一次看得到（資料庫只存雜湊）
create or replace function public.lab_admin_judge_save(pw text, name text, courses jsonb, password text default null, reset_password boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_name text := lab.norm_name(name);
  v_key text := lab.name_key(name);
  v_courses jsonb := coalesce(courses, '{}'::jsonb);
  v_pw text := nullif(lab.norm_name(password), '');
  acc lab.account;
  v_new boolean;
  c text;
  o jsonb;
  j lab.judge;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if v_name = '' or length(v_name) > 40 then return lab.err('bad_name', '姓名是空的或太長'); end if;
  if jsonb_typeof(v_courses) <> 'object' then return lab.err('bad_courses', '場次格式錯誤'); end if;
  if v_pw is not null and (length(v_pw) < 4 or length(v_pw) > 40) then return lab.err('bad_password', '密碼要 4 到 40 個字'); end if;
  -- 先鎖兩場再鎖帳號（順序見 schema.sql 開頭），不會和正在下單、評分的人互相卡死
  perform 1 from lab.course co order by co.course for update;
  select * into acc from lab.account a where a.name_key = v_key for update;
  v_new := not found;
  if not v_new and acc.role = 'student' then return lab.err('is_student', format('「%s」是學生，不能當業師', v_name)); end if;
  if not v_new and acc.role = 'admin' then return lab.err('is_admin', format('「%s」是後台帳號，不能當業師', v_name)); end if;
  if v_new then
    insert into lab.account (name_key, name, role) values (v_key, v_name, 'mentor')
    on conflict (name_key) do update set role = 'mentor', name = excluded.name;
  elsif acc.role <> 'mentor' then
    -- 原本是老師、助理或來賓：改成業師時一定要換密碼，原本的登入也失效
    update lab.account set role = 'mentor', name = v_name, keeper = false where name_key = v_key;
    v_new := true;
  end if;
  if v_new or coalesce(reset_password, false) or v_pw is not null then
    v_pw := coalesce(v_pw, lab.random_password());
    perform lab.set_password(v_key, v_pw);
  end if;
  perform lab.ensure_judges();
  foreach c in array array['wed', 'thu'] loop
    o := v_courses -> c;
    if o is null or jsonb_typeof(o) <> 'object' then continue; end if;
    -- 封盤之後才新增的業師不參與那一場（不然已經確認的得獎組會作廢）；真的要他補評，再到名單上勾選
    if v_new and exists (select 1 from lab.course co where co.course = c and co.phase = 'closed') then o := o - 'judging'; end if;
    select * into j from lab.judge ju where ju.name_key = v_key and ju.course = c;
    if coalesce((o ->> 'judging')::boolean, j.judging) <> j.judging
       or coalesce((o ->> 'reopened')::boolean, j.reopened) <> j.reopened then
      perform lab.angel_unconfirm(c);
    end if;
    update lab.judge ju
       set home = coalesce((o ->> 'home')::boolean, ju.home),
           judging = coalesce((o ->> 'judging')::boolean, ju.judging),
           reopened = coalesce((o ->> 'reopened')::boolean, ju.reopened)
     where ju.name_key = v_key and ju.course = c;
  end loop;
  return jsonb_build_object('name', v_name, 'password', v_pw, 'scoring', lab.admin_scoring());
end
$$;

create or replace function lab.random_password() returns text
language plpgsql volatile set search_path = '' as $$
declare
  v text;
begin
  -- 4 碼數字，印在名牌背面。不用 0 開頭（試算表會吃掉）、不用太好猜的，也不和別人重複
  loop
    v := (1000 + ('x' || encode(substr(uuid_send(gen_random_uuid()), 1, 4), 'hex'))::bit(32)::bigint % 9000)::text;
    exit when v !~ '^(.)\1\1\1$' and position(v in '0123456789') = 0 and position(v in '9876543210') = 0
          and not exists (select 1 from lab.account a where a.pin = v);
  end loop;
  return v;
end
$$;

-- 確認得獎組：封盤、每位參與的業師都評完，而且只能選最高分（同分時業師討論後選一組）
create or replace function public.lab_admin_angel_confirm(pw text, course text, grp text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_grp text := grp;
  cs lab.course;
  v_missing jsonb;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if not lab.valid_course(v_course) then return lab.err('bad_course', '場次錯誤'); end if;
  perform lab.expire_due(v_course);
  select * into cs from lab.course co where co.course = v_course for update;
  if cs.phase <> 'closed' then return lab.err('bad_phase', '封盤之後才能確認得獎組'); end if;
  v_missing := lab.score_missing(v_course);
  if jsonb_array_length(v_missing) > 0 then
    return lab.err('incomplete', format('還有 %s 位業師沒評完，可以重新開放他評分，或取消勾選參與評審', jsonb_array_length(v_missing)));
  end if;
  if v_grp is null or not (v_grp = any (lab.score_leaders(v_course))) then
    return lab.err('not_leader', '只能選平均最高的組');
  end if;
  update lab.course
     set angel = jsonb_build_array(v_grp), angel_confirmed_at = now(),
         angel_revealed = lab.course.angel_revealed and lab.course.angel = jsonb_build_array(v_grp)
   where lab.course.course = v_course;
  perform lab.apply_reveal();
  perform lab.bump();
  return lab.admin_scoring();
end
$$;

create or replace function public.lab_admin_angel_cancel(pw text, course text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if not lab.valid_course(course) then return lab.err('bad_course', '場次錯誤'); end if;
  perform lab.angel_unconfirm(course);
  return lab.admin_scoring();
end
$$;

-- 開始正式評分：清掉彩排的業師分數（紀錄留在 score_log），互評不受影響。
-- 還沒有任何一堂確認得獎組之前都可以按，盤開了也可以。開始過之後就不能再清，除非兩場都還原成未開盤（又彩排了一次）
create or replace function public.lab_admin_scores_start(pw text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  -- 正在存分數的業師先存完；之後存的會看到新的一輪
  perform 1 from lab.course co order by co.course for update;
  if exists (select 1 from lab.course co where co.angel_confirmed_at is not null) then
    return lab.err('angel_confirmed', '已經確認得獎組了，不能清掉分數');
  end if;
  if lab.score_round() > 0 and exists (select 1 from lab.course co where co.phase <> 'pending') then
    return lab.err('already_started', '已經開始正式評分了，不能再清一次');
  end if;
  insert into lab.score_log (course, grp, name_key, item, old_value, new_value)
  select s.course, s.grp, s.name_key, i.item, i.v, null
  from lab.score s cross join lateral (values ('creative', s.creative), ('visual', s.visual), ('experience', s.experience)) as i(item, v)
  where i.v is not null;
  delete from lab.score s where true;
  update lab.judge set reopened = false where reopened;
  update lab.event set official_at = now() where id = 1;
  return lab.admin_scoring();
end
$$;

-- 當天時間與互評期間（毫秒；null＝用預設算法）
create or replace function public.lab_admin_event(pw text, patch jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  p jsonb := coalesce(patch, '{}'::jsonb);
  e lab.event;
  k text;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if jsonb_typeof(p) <> 'object' then return lab.err('bad_event', '時間格式錯誤'); end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('wedStart', 'thuStart', 'breakAt', 'endAt', 'peerOpenAt', 'peerCloseAt') or jsonb_typeof(p -> k) not in ('number', 'null')
       or abs(coalesce((p ->> k)::numeric, 0)) > 4102444800000 then
      return lab.err('bad_event', '時間格式錯誤');
    end if;
  end loop;
  select * into e from lab.event ev where ev.id = 1 for update;
  if p ? 'wedStart' then e.wed_start := to_timestamp((p ->> 'wedStart')::numeric / 1000.0); end if;
  if p ? 'thuStart' then e.thu_start := to_timestamp((p ->> 'thuStart')::numeric / 1000.0); end if;
  if p ? 'breakAt' then e.break_at := to_timestamp((p ->> 'breakAt')::numeric / 1000.0); end if;
  if p ? 'endAt' then e.end_at := to_timestamp((p ->> 'endAt')::numeric / 1000.0); end if;
  if p ? 'peerOpenAt' then e.peer_open_at := to_timestamp((p ->> 'peerOpenAt')::numeric / 1000.0); end if;
  if p ? 'peerCloseAt' then e.peer_close_at := to_timestamp((p ->> 'peerCloseAt')::numeric / 1000.0); end if;
  if e.peer_open_at is null or e.peer_close_at is null or e.peer_close_at <= e.peer_open_at then
    return lab.err('bad_event', '互評的截止時間要晚於開放時間');
  end if;
  update lab.event ev set wed_start = e.wed_start, thu_start = e.thu_start, break_at = e.break_at, end_at = e.end_at,
         peer_open_at = e.peer_open_at, peer_close_at = e.peer_close_at where ev.id = 1;
  perform lab.bump();
  return lab.public_event();
end
$$;

-- ---------- 道具擺位：小工具 ----------

-- 3D 預演頁上這一組的代號：週三第 4 組是 vsai-4，週四第 2 組是 cross-2
create or replace function lab.stage_id(c text, g text) returns text
language sql immutable set search_path = '' as $$
  select case c when 'wed' then 'vsai-' when 'thu' then 'cross-' end || lab.group_num(g)
$$;

-- 各組填的擺位代碼，給 3D 預演頁用。只有代碼，沒有姓名和文字，所以可以公開
create or replace function lab.placement_codes() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(lab.stage_id(p.course, p.grp), p.code), '{}'::jsonb)
  from lab.placement p
  where p.code is not null and lab.stage_id(p.course, p.grp) is not null
    and exists (select 1 from lab.roster r where r.course = p.course and r.grp = p.grp)
$$;

-- 各組存好的作品名稱，給 3D 預演頁用；沒有填的組不列，頁面照它自己的
create or replace function lab.placement_works() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(lab.stage_id(p.course, p.grp), p.work), '{}'::jsonb)
  from lab.placement p
  where p.work <> '' and lab.stage_id(p.course, p.grp) is not null
    and exists (select 1 from lab.roster r where r.course = p.course and r.grp = p.grp)
$$;

-- ---------- 中場休息的電視畫面 ----------

-- 電視用的 3D 場景（真名已經換成代號）。known＝手上那一份的更新時間，沒有變就不重傳
create or replace function public.lab_tv_page(known double precision default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  p lab.site_page;
begin
  if not coalesce((select e.tv_scene from lab.event e where e.id = 1), false) then return jsonb_build_object('updatedAt', null, 'html', null); end if;
  select * into p from lab.site_page sp where sp.id = 'tv';
  if not found then return jsonb_build_object('updatedAt', null, 'html', null); end if;
  return jsonb_build_object('updatedAt', lab.ms(p.updated_at), 'html', case when known is distinct from lab.ms(p.updated_at)::double precision then p.html end,
                            'picks', lab.placement_codes(), 'works', lab.placement_works());
end
$$;

-- 登入頁的「現場模擬圖」（3D 和 2D 道具圖），不用登入。known 的意思同上
create or replace function public.lab_preview_page(known double precision default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_build_object('updatedAt', lab.ms(sp.updated_at), 'html', case when known is distinct from lab.ms(sp.updated_at)::double precision then sp.html end,
                              'picks', lab.placement_codes(), 'works', lab.placement_works())
    from lab.site_page sp where sp.id = 'public'), jsonb_build_object('updatedAt', null, 'html', null))
$$;

-- 後台開關：中場時電視要不要播 3D
create or replace function public.lab_admin_tv(pw text, on_off boolean) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  update lab.event e set tv_scene = coalesce(on_off, true) where e.id = 1;
  perform lab.bump();
  return lab.admin_overview();
end
$$;

-- ---------- 背景音樂（Spotify） ----------

-- 只記要不要播、由哪個分頁播。Spotify 的登入資料留在播音樂的那台電腦，不會存進來；播放清單在後台設定，不寫在公開的程式裡。
-- client_id 是 Spotify 應用程式的公開識別碼，不是密鑰
create table if not exists lab.music (
  id int primary key default 1 check (id = 1),
  client_id text,
  playlist text,
  playing boolean not null default false,
  -- 按播放時流程在哪一段（shared/music.ts）：流程走到下一段，播放的電腦就會停下來
  moment text,
  cmd bigint not null default 0,
  volume int not null default 60 check (volume between 0 and 100),
  next_n bigint not null default 0,
  prev_n bigint not null default 0,
  device text,
  seen_at timestamptz,
  status jsonb
);
alter table lab.music enable row level security;
insert into lab.music (id) values (1) on conflict (id) do nothing;

create or replace function lab.music_json() returns jsonb
language sql stable set search_path = '' as $$
  -- 播放的分頁 30 秒沒消息就不算在播：它連不上伺服器 30 秒也會自己停
  select jsonb_build_object('clientId', m.client_id, 'playlist', m.playlist,
                            'playing', m.playing and coalesce(m.seen_at > now() - interval '30 seconds', false), 'moment', m.moment, 'cmd', m.cmd,
                            'volume', m.volume, 'next', m.next_n, 'prev', m.prev_n, 'device', m.device,
                            'online', coalesce(m.device is not null and m.seen_at > now() - interval '10 seconds', false),
                            'status', m.status)
  from lab.music m where m.id = 1
$$;

-- 看狀態、設定、控制。patch：clientId、playlist、volume、play（流程在哪一段）、pause、skip（1 或 -1）、device（由哪個分頁播；空字串＝沒有）、cmd（指令還是這一個才做）
create or replace function public.lab_admin_music(pw text, patch jsonb default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  p jsonb := coalesce(patch, '{}'::jsonb);
  v_client text := lower(btrim(p ->> 'clientId'));
  v_list text := btrim(p ->> 'playlist');
  v_volume numeric;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if jsonb_typeof(p) <> 'object' then return lab.err('bad_patch', '內容格式錯誤'); end if;
  if p = '{}'::jsonb then return lab.music_json(); end if;
  if v_client <> '' and v_client !~ '^[0-9a-f]{32}$' then
    return lab.err('bad_client', 'Client ID 是 32 個英文和數字，請從 Spotify 開發者網站整串複製');
  end if;
  if v_list <> '' then
    -- 分享連結、spotify:playlist:… 或只有 id 都可以
    v_list := coalesce(substring(v_list from 'playlist[/:]([A-Za-z0-9]{22})'), substring(v_list from '^([A-Za-z0-9]{22})$'));
    if v_list is null then return lab.err('bad_playlist', '這不是 Spotify 播放清單的連結'); end if;
  end if;
  if p ? 'volume' then
    if jsonb_typeof(p -> 'volume') <> 'number' then return lab.err('bad_volume', '音量是 0 到 100'); end if;
    v_volume := least(100, greatest(0, round((p ->> 'volume')::numeric)));
  end if;
  update lab.music m
     set client_id = case when p ? 'clientId' then nullif(v_client, '') else m.client_id end,
         playlist = case when p ? 'playlist' then nullif(v_list, '') else m.playlist end,
         volume = coalesce(v_volume::int, m.volume),
         playing = case when p ? 'device' or p ? 'pause' then false when p ->> 'play' is not null then true else m.playing end,
         moment = case when p ->> 'play' is not null then left(p ->> 'play', 40) else m.moment end,
         cmd = m.cmd + case when p ? 'device' or p ? 'pause' or p ->> 'play' is not null then 1 else 0 end,
         next_n = m.next_n + case when p ->> 'skip' = '1' then 1 else 0 end,
         prev_n = m.prev_n + case when p ->> 'skip' = '-1' then 1 else 0 end,
         device = case when p ? 'device' then nullif(left(p ->> 'device', 40), '') else m.device end,
         seen_at = case when p ? 'device' then now() else m.seen_at end,
         status = case when p ? 'device' then null else m.status end
   -- 播放的電腦自己停下來時會附上它看到的 cmd：這中間有人又按了播放或換了電腦，就不算數
   where m.id = 1 and (not (p ? 'cmd') or m.cmd::text = p ->> 'cmd');
  return lab.music_json();
end
$$;

-- 負責播放的分頁每秒回報一次，順便拿到最新的指令。已經換成別台時不會蓋掉它的狀態
create or replace function public.lab_admin_music_report(pw text, who text, status jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_status jsonb;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  -- 封面和連結會放到公開的大螢幕上：只收 Spotify 自己的網址
  v_status := jsonb_strip_nulls(jsonb_build_object(
    'state', left(status ->> 'state', 20), 'title', left(status ->> 'title', 200), 'artist', left(status ->> 'artist', 200),
    'album', left(status ->> 'album', 200),
    'cover', case when status ->> 'cover' ~ '^https://([a-z0-9-]+\.)*(scdn\.co|spotifycdn\.com)/[A-Za-z0-9/_-]{1,200}$' then status ->> 'cover' end,
    'link', case when status ->> 'link' ~ '^https://open\.spotify\.com/track/[A-Za-z0-9]{22}$' then status ->> 'link' end,
    'message', left(status ->> 'message', 200), 'trace', left(status ->> 'trace', 600)));
  -- 沒有變就 3 秒才寫一次。超過 30 秒才又出現：這中間按的播放不算數，不然會隔很久突然響
  update lab.music m set seen_at = now(), status = v_status,
         playing = m.playing and coalesce(m.seen_at > now() - interval '30 seconds', false)
   where m.id = 1 and m.device = who
     and (m.status is distinct from v_status or m.seen_at is null or m.seen_at < now() - interval '3 seconds');
  return lab.music_json();
end
$$;

-- 現在播的歌（公開，LED 牆和電視用）：真的在放的時候才有，播放的電腦 10 秒沒消息就當作沒有
create or replace function public.lab_now_playing() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('song', (
    select jsonb_strip_nulls(jsonb_build_object('title', m.status ->> 'title', 'artist', m.status ->> 'artist', 'album', m.status ->> 'album',
                                                'cover', m.status ->> 'cover', 'link', m.status ->> 'link'))
    from lab.music m
    where m.id = 1 and m.playing and m.status ->> 'state' = 'playing' and m.status ->> 'title' is not null
      and m.seen_at > now() - interval '10 seconds'))
$$;

-- ---------- 助教後台：互評 ----------

-- 一位學生的互評填到哪裡：total＝總共幾項（每個人三個分數＋一段印象，自己不用寫印象，加最後兩題），left＝還有幾項沒填，
-- people＝還沒填完的人（自己排第一個），ends＝最後兩題還有幾題。算法和學生看到的「還有 N 項」一樣。
-- 送出過的看送出的版本（之後換了組員就會少），還沒送出的看草稿
create or replace function lab.peer_progress(c text, k text) returns jsonb
language sql stable set search_path = '' as $$
  with f as (
    select f.submitted_at is not null as sent, f.draft, f.q_role, f.q_thanks
    from (values (1)) as one(x) left join lab.peer_form f on f.course = c and f.name_key = k
  ), m as (
    select r.name, r.name_key = k as self,
           case when f.sent then case when i.rater is null then 3 else 0 end
                else 3 - (select count(*)::int from jsonb_array_elements(case when jsonb_typeof(f.draft -> 'scores' -> r.name) = 'array' then f.draft -> 'scores' -> r.name else '[]'::jsonb end) v
                          where jsonb_typeof(v) = 'number') end as scores,
           case when r.name_key = k then 0
                when lab.clean_text(case when f.sent then i.note else f.draft -> 'notes' ->> r.name end, 1000) = '' then 1 else 0 end as note
    from f, lab.roster r
    left join lab.peer_item i on i.course = c and i.rater = k and i.target = r.name_key
    where r.course = c and r.grp = (select me.grp from lab.roster me where me.course = c and me.name_key = k)
  ), e as (
    select case when lab.clean_text(case when f.sent then f.q_role else f.draft ->> 'role' end, 1000) = '' then 1 else 0 end
         + case when lab.clean_text(case when f.sent then f.q_thanks else f.draft ->> 'thanks' end, 1000) = '' then 1 else 0 end as n
    from f
  )
  select jsonb_build_object(
    'total', (select count(*) * 4 - 1 + 2 from m),
    'left', (select coalesce(sum(m.scores + m.note), 0) from m) + (select e.n from e),
    'people', (select coalesce(jsonb_agg(m.name order by m.self desc, m.name collate "C"), '[]'::jsonb) from m where m.scores + m.note > 0),
    'ends', (select e.n from e))
$$;

create or replace function lab.admin_peer() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'openAt', lab.ms(e.peer_open_at), 'closeAt', lab.ms(e.peer_close_at), 'now', lab.ms(now()),
    'courses', (select jsonb_object_agg(c.course, (
      select coalesce(jsonb_agg(jsonb_build_object(
        'name', g.name, 'group', g.grp,
        'submittedAt', lab.ms(g.submitted_at), 'draftAt', lab.ms(g.draft_at), 'extendUntil', lab.ms(g.extend_until),
        'raters', g.raters, 'mates', g.mates,
        'peer', case when g.raters > 0 then jsonb_build_array(round(g.avg_join, 6), round(g.avg_discuss, 6), round(g.avg_deliver, 6)) end,
        'self', case when g.self_join is not null then jsonb_build_array(g.self_join, g.self_discuss, g.self_deliver) end,
        'score', g.score, 'adjusted', g.adjusted, 'reason', g.reason, 'progress', lab.peer_progress(c.course, g.name_key))
        order by lab.group_num(g.grp) nulls last, g.grp collate "C", g.name collate "C"), '[]'::jsonb)
      from lab.peer_grades(c.course) g)) from (values ('wed'), ('thu')) as c(course)))
  from lab.event e where e.id = 1
$$;

create or replace function public.lab_admin_peer(pw text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  return lab.admin_peer();
end
$$;

-- 一堂課送出的互評原始內容（含是誰寫的），只給助教
create or replace function lab.peer_raw(c text) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'rater', r.name, 'group', r.grp, 'submittedAt', lab.ms(f.submitted_at), 'role', f.q_role, 'thanks', f.q_thanks,
    'items', (select coalesce(jsonb_agg(jsonb_build_object('target', coalesce(t.name, i.target), 'self', i.target = i.rater,
                'scores', jsonb_build_array(i.join_in, i.discuss, i.deliver), 'note', i.note)
                order by (i.target = i.rater) desc, t.name collate "C"), '[]'::jsonb)
              from lab.peer_item i left join lab.roster t on t.course = i.course and t.name_key = i.target
              where i.course = c and i.rater = f.name_key))
    order by lab.group_num(r.grp) nulls last, r.grp collate "C", r.name collate "C"), '[]'::jsonb)
  from lab.peer_form f join lab.roster r on r.course = f.course and r.name_key = f.name_key
  where f.course = c and f.submitted_at is not null
$$;

create or replace function public.lab_admin_peer_raw(pw text, course text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if not lab.valid_course(course) then return lab.err('bad_course', '場次錯誤'); end if;
  return jsonb_build_object('course', course, 'forms', lab.peer_raw(course));
end
$$;

-- 替一位學生延長互評（until 是 null＝取消延長）
create or replace function public.lab_admin_peer_extend(pw text, course text, name text, until bigint default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_key text := lab.name_key(name);
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if not lab.valid_course(v_course) then return lab.err('bad_course', '場次錯誤'); end if;
  if not exists (select 1 from lab.roster r where r.course = v_course and r.name_key = v_key) then return lab.err('not_found', '名單上沒有這位學生'); end if;
  if until is not null and (until < 0 or until > 4102444800000) then return lab.err('bad_event', '時間格式錯誤'); end if;
  insert into lab.peer_form as f (course, name_key, extend_until) values (v_course, v_key, to_timestamp(until / 1000.0))
  on conflict on constraint peer_form_pkey do update set extend_until = excluded.extend_until;
  return lab.admin_peer();
end
$$;

-- 一次替整堂課還沒填完的人延長（沒送出的、送出後要補新組員的）；填完的人、已經延長到更晚的人不動。
-- until 是 null：取消這些人的延長（選錯日期時先取消再重新延長）
create or replace function public.lab_admin_peer_extend_rest(pw text, course text, until bigint) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_until timestamptz;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if not lab.valid_course(v_course) then return lab.err('bad_course', '場次錯誤'); end if;
  if until is not null and (until < 0 or until > 4102444800000) then return lab.err('bad_event', '時間格式錯誤'); end if;
  v_until := to_timestamp(until / 1000.0);
  if v_until <= now() or v_until <= (select e.peer_close_at from lab.event e where e.id = 1) then
    return lab.err('bad_event', '要晚於現在和大家的截止時間');
  end if;
  -- 一次改很多人：先鎖兩場，不會和匯入名單互相卡死
  perform 1 from lab.course co order by co.course for update;
  if v_until is null then
    update lab.peer_form f set extend_until = null
     where f.course = v_course and f.extend_until is not null
       and (f.submitted_at is null or (lab.peer_progress(v_course, f.name_key) ->> 'left')::int > 0);
    return lab.admin_peer();
  end if;
  insert into lab.peer_form as f (course, name_key, extend_until)
  select v_course, r.name_key, v_until
  from lab.roster r left join lab.peer_form x on x.course = r.course and x.name_key = r.name_key
  where r.course = v_course
    and (x.submitted_at is null or (lab.peer_progress(v_course, r.name_key) ->> 'left')::int > 0)
  order by r.name_key
  on conflict on constraint peer_form_pkey do update set extend_until = greatest(f.extend_until, excluded.extend_until);
  return lab.admin_peer();
end
$$;

-- 調整互評成績（score 是 null＝回到系統算的分數）
create or replace function public.lab_admin_peer_adjust(pw text, course text, name text, score numeric default null, reason text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_key text := lab.name_key(name);
  v_score numeric := round(score, 2);
  v_reason text := lab.clean_text(reason, 200);
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if not lab.valid_course(v_course) then return lab.err('bad_course', '場次錯誤'); end if;
  if not exists (select 1 from lab.roster r where r.course = v_course and r.name_key = v_key) then return lab.err('not_found', '名單上沒有這位學生'); end if;
  if v_score is null then
    delete from lab.peer_adjust a where a.course = v_course and a.name_key = v_key;
  else
    if v_score < 0 or v_score > 100 then return lab.err('bad_value', '分數要在 0 到 100 之間'); end if;
    if v_reason = '' then return lab.err('no_reason', '請寫調整的原因'); end if;
    insert into lab.peer_adjust as a (course, name_key, score, reason) values (v_course, v_key, v_score, v_reason)
    on conflict on constraint peer_adjust_pkey do update set score = excluded.score, reason = excluded.reason, at = now();
  end if;
  return lab.admin_peer();
end
$$;

-- ---------- 助教後台：各組資料、其他成績、匯出 ----------

create or replace function lab.admin_materials() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_object_agg(c.course, (
    select coalesce(jsonb_agg(jsonb_build_object('group', u.grp, 'items', lab.materials(c.course, u.grp)) order by u.ord), '[]'::jsonb)
    from unnest(lab.present_order(c.course)) with ordinality as u(grp, ord)))
  from (values ('wed'), ('thu')) as c(course)
$$;

create or replace function public.lab_admin_materials(pw text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  return lab.admin_materials();
end
$$;

-- 整組換掉：items = [{kind, title, url, body}]。網址只接受 https（擋掉 javascript: 這類連結）
create or replace function public.lab_admin_material_save(pw text, course text, grp text, items jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_grp text := grp;
  e jsonb;
  i int := 0;
  v_url text;
  v_title text;
  v_body text;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if not lab.valid_course(v_course) then return lab.err('bad_course', '場次錯誤'); end if;
  if v_grp is null or not (v_grp = any (lab.groups(v_course))) then return lab.err('unknown_group', '沒有這個組別'); end if;
  if items is null or jsonb_typeof(items) <> 'array' or jsonb_array_length(items) > 40 then return lab.err('bad_items', '資料格式錯誤或太多筆'); end if;
  for e in select x from jsonb_array_elements(items) x loop
    i := i + 1;
    v_url := btrim(coalesce(e ->> 'url', ''));
    if coalesce(e ->> 'kind', '') not in ('deck', 'work', 'home', 'feedback') then return lab.err('bad_items', format('第 %s 筆：種類錯誤', i)); end if;
    if v_url <> '' and (v_url !~* '^https://[^\s<>"]+$' or length(v_url) > 1000) then
      return lab.err('bad_url', format('第 %s 筆：網址要用 https:// 開頭', i));
    end if;
    if lab.clean_text(e ->> 'title', 200) = '' and lab.clean_text(e ->> 'body', 4000) = '' then
      return lab.err('bad_items', format('第 %s 筆：標題和內容都是空的', i));
    end if;
  end loop;
  delete from lab.material m where m.course = v_course and m.grp = v_grp;
  insert into lab.material (course, grp, kind, title, url, body, pos)
  select v_course, v_grp, x ->> 'kind', lab.clean_text(x ->> 'title', 200), btrim(coalesce(x ->> 'url', '')), lab.clean_text(x ->> 'body', 4000), o::int
  from jsonb_array_elements(items) with ordinality as t(x, o);
  return lab.admin_materials();
end
$$;

-- 助教貼上的分數：rows = [{name, attendance, homework, personal}]；沒有的欄位留空
create or replace function public.lab_admin_grades_save(pw text, course text, entries jsonb, apply boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_course text := course;
  v_errors text[] := '{}';
  v_rows jsonb := '[]'::jsonb;
  e jsonb;
  i int := 0;
  v_key text;
  f text;
  v_bad boolean;
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if not lab.valid_course(v_course) then return lab.err('bad_course', '場次錯誤'); end if;
  if entries is null or jsonb_typeof(entries) <> 'array' or jsonb_array_length(entries) > 500 then return lab.err('bad_items', '資料格式錯誤'); end if;
  for e in select x from jsonb_array_elements(entries) x loop
    i := i + 1;
    v_key := lab.name_key(e ->> 'name');
    if not exists (select 1 from lab.roster r where r.course = v_course and r.name_key = v_key) then
      v_errors := v_errors || format('第 %s 筆：名單上沒有「%s」', i, left(coalesce(e ->> 'name', ''), 40)); continue;
    end if;
    v_bad := false;
    foreach f in array array['attendance', 'homework', 'personal'] loop
      if jsonb_typeof(e -> f) not in ('number', 'null') or (jsonb_typeof(e -> f) = 'number' and (e ->> f)::numeric not between 0 and 100) then
        v_bad := true;
      end if;
    end loop;
    if v_bad then v_errors := v_errors || format('第 %s 筆：「%s」的分數要在 0 到 100 之間', i, left(e ->> 'name', 40)); continue; end if;
    v_rows := v_rows || jsonb_build_array(e || jsonb_build_object('key', v_key));
  end loop;
  if coalesce(apply, false) and coalesce(array_length(v_errors, 1), 0) = 0 then
    insert into lab.extra_grade as g (course, name_key, attendance, homework, personal)
    select distinct on (x ->> 'key') v_course, x ->> 'key', (x ->> 'attendance')::numeric, (x ->> 'homework')::numeric, (x ->> 'personal')::numeric
    from jsonb_array_elements(v_rows) with ordinality as t(x, o) order by x ->> 'key', o desc
    on conflict on constraint extra_grade_pkey do update
      set attendance = excluded.attendance, homework = excluded.homework, personal = excluded.personal;
  end if;
  return jsonb_build_object('ok', coalesce(array_length(v_errors, 1), 0) = 0,
    'applied', coalesce(apply, false) and coalesce(array_length(v_errors, 1), 0) = 0,
    'rows', jsonb_array_length(v_rows), 'errors', to_jsonb(v_errors[1:30]));
end
$$;

-- Excel 需要的全部資料
create or replace function public.lab_admin_export(pw text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  perform lab.expire_due('wed');
  perform lab.expire_due('thu');
  perform lab.ensure_judges();
  return jsonb_build_object(
    'at', lab.ms(now()),
    'scoring', lab.admin_scoring(),
    'peer', lab.admin_peer(),
    'raw', jsonb_build_object('wed', lab.peer_raw('wed'), 'thu', lab.peer_raw('thu')),
    'extra', (select jsonb_object_agg(c.course, (
        select coalesce(jsonb_object_agg(r.name, jsonb_build_object('attendance', x.attendance, 'homework', x.homework, 'personal', x.personal)), '{}'::jsonb)
        from lab.extra_grade x join lab.roster r on r.course = x.course and r.name_key = x.name_key where x.course = c.course))
      from (values ('wed'), ('thu')) as c(course)));
end
$$;

-- ---------- 道具擺位：學生填、助教看 ----------

create or replace function lab.placement_json(p lab.placement) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('work', p.work, 'code', p.code, 'lines', p.lines, 'place', p.place, 'own', p.own, 'note', p.note,
                            'by', p.by_name, 'at', lab.ms(p.updated_at))
$$;

-- 這位學生的每一組：有沒有人填過、誰填的、填了什麼
create or replace function lab.placement_state(k text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'open', lab.placement_is_open(),
    'closeAt', lab.ms(e.placement_close_at),
    'courses', coalesce((
      select jsonb_agg(jsonb_build_object(
        'course', me.course, 'group', me.grp, 'stage', lab.stage_id(me.course, me.grp),
        'hint', coalesce((select lab.clean_work(gi.work_hint) from lab.group_info gi where gi.course = me.course and gi.grp = me.grp), ''),
        'saved', case when p.grp is not null then lab.placement_json(p) || jsonb_build_object('mine', p.by_key = k) end)
        order by me.course desc)
      from lab.roster me left join lab.placement p on p.course = me.course and p.grp = me.grp
      where me.name_key = k), '[]'::jsonb))
  from lab.event e where e.id = 1
$$;

create or replace function public.lab_placement(token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
begin
  if v_key is null then return lab.err('bad_session', '請重新登入'); end if;
  if lab.role_of(v_key) <> 'student' then return lab.err('forbidden', '只有學生要填道具擺位'); end if;
  return lab.placement_state(v_key);
end
$$;

-- 存這一組的擺位。form.group＝打開時是哪一組；base＝打開時看到的那一份的時間（還沒有人填過是 0）：
-- 填的這段時間有組員先存了，就不蓋掉，回傳 conflict 和現在的內容，讓學生決定要留哪一份。
-- 內容和現在這一份一樣就當作存好了（手機訊號不好時會重送），不多記一筆
create or replace function public.lab_placement_save(token text, course text, form jsonb, base numeric default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := lab.session_key(token);
  v_course text := course;
  v_base numeric := coalesce(base, 0);
  v_grp text;
  v_name text;
  v_from text;
  v_work text;
  v_code text;
  v_lines jsonb;
  v_place text;
  v_own text;
  v_note text;
  v_at timestamptz;
  v_now lab.placement;
begin
  if v_key is null then return lab.err('bad_session', '請重新登入'); end if;
  if lab.role_of(v_key) <> 'student' then return lab.err('forbidden', '只有學生要填道具擺位'); end if;
  if not lab.valid_course(v_course) then return lab.err('bad_course', '場次錯誤'); end if;
  -- 助教正在匯入名單、改組名：等他改完再看是哪一組
  perform 1 from lab.course co where co.course = v_course for share;
  select r.grp, r.name into v_grp, v_name from lab.roster r where r.course = v_course and r.name_key = v_key;
  if v_grp is null then return lab.err('not_in_course', '你不在這堂課的名單上'); end if;
  if form is null or jsonb_typeof(form) <> 'object' or length(form::text) > 20000 then return lab.err('bad_form', '內容格式錯誤或太長'); end if;
  -- 填到一半被換到別組：這一份是照原本那一組的器材擺的。只是改組名（還是同一個組號）就沒關係
  v_from := form ->> 'group';
  if v_from <> v_grp and lab.stage_id(v_course, v_from) is distinct from lab.stage_id(v_course, v_grp) then
    return lab.err('group_moved', format('你現在在「%s」，這一份是原本那一組的，沒有存進去', v_grp));
  end if;
  -- 同一組的兩個人同時存：排隊，後到的那個人才看得到前一個人存的
  perform 1 from lab.event e where e.id = 1 for update;
  if not coalesce(lab.placement_is_open(), false) then
    return lab.err('placement_closed', '道具擺位已經截止，要改請找助教');
  end if;
  if jsonb_typeof(form -> 'code') = 'string' and form ->> 'code' ~ '^[0-3](-([0-9a-z]{5}){1,5})?$' then v_code := form ->> 'code'; end if;
  select coalesce(jsonb_agg(t.x order by t.o), '[]'::jsonb) into v_lines
  from (select lab.clean_text(e.v #>> '{}', 120) as x, e.o
        from jsonb_array_elements(case when jsonb_typeof(form -> 'lines') = 'array' then form -> 'lines' else '[]'::jsonb end) with ordinality as e(v, o)
        where jsonb_typeof(e.v) = 'string' and e.o <= 10) t
  where v_code is not null and t.x <> '';
  v_place := case when jsonb_typeof(form -> 'place') = 'string' then lab.clean_text(form ->> 'place', 500) else '' end;
  v_own := case when jsonb_typeof(form -> 'own') = 'string' then lab.clean_text(form ->> 'own', 500) else '' end;
  v_note := case when jsonb_typeof(form -> 'note') = 'string' then lab.clean_text(form ->> 'note', 500) else '' end;
  if v_code is null and v_place = '' then return lab.err('incomplete', '還沒寫道具要放在哪裡'); end if;
  if v_code is not null then v_place := ''; end if;

  select * into v_now from lab.placement p where p.course = v_course and p.grp = v_grp;
  -- 沒有帶作品名稱的是改版前就打開的網頁：原本填好的名稱留著
  v_work := case when jsonb_typeof(form -> 'work') = 'string' then lab.clean_work(form ->> 'work') else coalesce(v_now.work, '') end;
  if v_now.grp is not null then
    if (v_now.work, v_now.code, v_now.lines, v_now.place, v_now.own, v_now.note) is not distinct from (v_work, v_code, v_lines, v_place, v_own, v_note) then
      return lab.placement_state(v_key);
    end if;
    if lab.ms(v_now.updated_at) <> v_base then
      return jsonb_build_object('conflict', true, 'state', lab.placement_state(v_key));
    end if;
  end if;

  v_at := clock_timestamp();
  insert into lab.placement (course, grp, work, code, lines, place, own, note, by_key, by_name, updated_at)
  values (v_course, v_grp, v_work, v_code, v_lines, v_place, v_own, v_note, v_key, v_name, v_at)
  on conflict on constraint placement_pkey do update
    set work = excluded.work, code = excluded.code, lines = excluded.lines, place = excluded.place, own = excluded.own, note = excluded.note,
        by_key = excluded.by_key, by_name = excluded.by_name, updated_at = excluded.updated_at;
  insert into lab.placement_log (at, course, grp, by_key, by_name, form)
  values (v_at, v_course, v_grp, v_key, v_name,
          jsonb_build_object('work', v_work, 'code', v_code, 'lines', v_lines, 'place', v_place, 'own', v_own, 'note', v_note));
  perform lab.bump();
  return lab.placement_state(v_key);
end
$$;

-- 後台：每一組填了沒、填了什麼、改過幾次（最近 20 次）
create or replace function lab.admin_placement() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'open', lab.placement_is_open(),
    'closeAt', lab.ms(e.placement_close_at),
    'now', lab.ms(now()),
    'codes', lab.placement_codes(),
    'works', lab.placement_works(),
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
        'course', g.course, 'group', g.grp, 'stage', lab.stage_id(g.course, g.grp),
        'saved', case when p.grp is not null then lab.placement_json(p) end,
        'log', coalesce((select jsonb_agg(jsonb_build_object('by', l.by_name, 'at', lab.ms(l.at), 'work', '') || l.form order by l.id desc)
                         from (select * from lab.placement_log pl where pl.course = g.course and pl.grp = g.grp order by pl.id desc limit 20) l), '[]'::jsonb))
        order by g.course desc, g.o)
      from (select c.course, u.grp, u.o from (values ('wed'), ('thu')) as c(course)
            cross join lateral unnest(lab.present_order(c.course)) with ordinality as u(grp, o)) g
      left join lab.placement p on p.course = g.course and p.grp = g.grp), '[]'::jsonb))
  from lab.event e where e.id = 1
$$;

create or replace function public.lab_admin_placement(pw text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  return lab.admin_placement();
end
$$;

-- 開始收、停止收。過了截止時間才重新開放：原本的截止時間不算了，收到助教再關掉為止
create or replace function public.lab_admin_placement_open(pw text, on_off boolean) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  update lab.event e
     set placement_open = coalesce(on_off, true),
         placement_close_at = case when coalesce(on_off, true) and e.placement_close_at <= now() then null else e.placement_close_at end
   where e.id = 1;
  perform lab.bump();
  return lab.admin_placement();
end
$$;

-- 改截止時間（until：毫秒）。已經截止或關掉的，會重新開始收
create or replace function public.lab_admin_placement_close(pw text, until bigint) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if until is null or until > 4102444800000 or until <= lab.ms(now()) then return lab.err('bad_time', '請選還沒到的時間'); end if;
  update lab.event e set placement_open = true, placement_close_at = to_timestamp(until / 1000.0) where e.id = 1;
  perform lab.bump();
  return lab.admin_placement();
end
$$;

-- ---------- 權限 ----------

select lab.ensure_judges();

revoke all on all tables in schema lab from public;
revoke all on all functions in schema lab from public;
do $$
declare
  fn text;
  has_role boolean;
begin
  select exists (select 1 from pg_roles where rolname = 'anon') into has_role;
  foreach fn in array array[
    'lab_judge(text)', 'lab_judge_save(text, text, text, text, numeric, numeric, numeric)', 'lab_judge_group(text, text, text)',
    'lab_peer(text)', 'lab_peer_draft(text, text, jsonb, numeric)', 'lab_peer_submit(text, text, jsonb)',
    'lab_admin_scoring(text)', 'lab_admin_judge_save(text, text, jsonb, text, boolean)',
    'lab_admin_angel_confirm(text, text, text)', 'lab_admin_angel_cancel(text, text)', 'lab_admin_scores_start(text)',
    'lab_admin_event(text, jsonb)', 'lab_tv_page(double precision)', 'lab_preview_page(double precision)', 'lab_admin_tv(text, boolean)',
    'lab_admin_music(text, jsonb)', 'lab_admin_music_report(text, text, jsonb)', 'lab_now_playing()', 'lab_admin_peer(text)', 'lab_admin_peer_raw(text, text)',
    'lab_admin_peer_extend(text, text, text, bigint)', 'lab_admin_peer_extend_rest(text, text, bigint)', 'lab_admin_peer_adjust(text, text, text, numeric, text)',
    'lab_admin_materials(text)', 'lab_admin_material_save(text, text, text, jsonb)',
    'lab_admin_grades_save(text, text, jsonb, boolean)', 'lab_admin_export(text)',
    'lab_placement(text)', 'lab_placement_save(text, text, jsonb, numeric)', 'lab_admin_placement(text)', 'lab_admin_placement_open(text, boolean)',
    'lab_admin_placement_close(text, bigint)'
  ] loop
    execute format('revoke all on function public.%s from public', fn);
    if has_role then
      execute format('grant execute on function public.%s to anon, authenticated', fn);
    end if;
  end loop;
end
$$;

notify pgrst, 'reload schema';
