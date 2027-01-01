-- 正式版（expo）的學生名單：從投資網（invest）複製名單和學生的密碼雜湊，學生用原本的名字＋生日四碼登入。
-- 只讀 invest 和 lab，不會改它們。只在剛建好時執行一次：之後加人、換組、改組名、刪人都在正式版後台改（那裡會連已經填的資料一起搬），
-- 再跑一次會把刪掉的人和改過的組名帶回來，所以有名單就停下來。
do $$
begin
  if not exists (select 1 from invest.roster) then raise exception '投資網沒有名單'; end if;
  if exists (select 1 from expo.roster) then raise exception '正式版已經有名單了，要加人請在正式版後台匯入'; end if;
end
$$;

insert into expo.roster (course, name_key, name, grp)
select r.course, r.name_key, r.name, r.grp from invest.roster r
on conflict (course, name_key) do nothing;

select expo.ensure_student_accounts();

-- 已經有密碼的不動（可能在正式版改過了）
update expo.account a set salt = i.salt, pw_hash = i.pw_hash, fails = 0, locked_until = null
from invest.account i
where i.name_key = a.name_key and i.role = 'student' and a.role = 'student' and a.pw_hash is null and i.pw_hash is not null;

-- 各組作品的一句話和封面照片：正式版還沒填的才帶過來
insert into expo.group_info (course, grp, slogan, cover, cover_ver)
select g.course, g.grp, g.slogan, g.cover, g.cover_ver from invest.group_info g
where exists (select 1 from expo.roster r where r.course = g.course and r.grp = g.grp)
on conflict (course, grp) do nothing;

-- 後台帳號和備用密碼（都是雜湊）、音樂的播放清單：和測試版一樣，正式版已經有的不動
insert into expo.account (name_key, name, role, salt, pw_hash)
select a.name_key, a.name, a.role, a.salt, a.pw_hash from lab.account a
where a.role = 'admin' and a.pw_hash is not null and not exists (select 1 from invest.roster r where r.name_key = a.name_key)
on conflict (name_key) do nothing;
update expo.config c set admin_hash = l.admin_hash from lab.config l where l.id = 1 and c.id = 1 and c.admin_hash is null;
update expo.music m set client_id = l.client_id, playlist = l.playlist from lab.music l where l.id = 1 and m.id = 1 and m.client_id is null;

select expo.bump();
