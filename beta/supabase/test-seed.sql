-- =====================================================================
-- 測試版專用：假名單、假業師、假評語和四種「情境」。正式站不要執行這個檔案。
--
-- 接在 schema.sql、score.sql 後面執行：
--   select lab.test_scene('live');
-- 名字、組名、分數、評語全部是編的。
-- =====================================================================

create table if not exists lab.test_text (kind text not null, n int not null, body text not null, primary key (kind, n));
alter table lab.test_text enable row level security;
insert into lab.test_text (kind, n, body)
select v.kind, v.n, v.body from (values
  ('note', 1, '討論時很會整理大家的想法，常常幫忙把方向拉回來'),
  ('note', 2, '做事很快，交代的東西都會準時給'),
  ('note', 3, '話不多，但是每次提的問題都很關鍵'),
  ('note', 4, '願意陪大家測試到很晚，很可靠'),
  ('note', 5, '點子很多，有時候會跳太快，後來都有補回來'),
  ('note', 6, '前期比較少出現，後面有把進度追上'),
  ('note', 7, '技術問題找對方都能解決，也會教我們怎麼做'),
  ('note', 8, '很會照顧大家的情緒，團隊氣氛都靠這個人'),
  ('note', 9, '細節很用心，畫面的小地方都會再修一次'),
  ('note', 10, '訊息常常比較晚回，希望可以早一點說'),
  ('role', 1, 'TouchDesigner 和感測器串接'),
  ('role', 2, '視覺設計、畫面風格和簡報'),
  ('role', 3, '企劃、進度安排和上台報告'),
  ('role', 4, '聲音設計和現場測試'),
  ('role', 5, '裝置外殼、材料採買和組裝'),
  ('role', 6, '程式除錯和場地設定'),
  ('thanks', 1, '謝謝大家在最後一週一起留下來測試'),
  ('thanks', 2, '希望下次可以早一點把分工說清楚'),
  ('thanks', 3, '謝謝組員願意重做一次互動流程'),
  ('thanks', 4, '開會時間常常喬不攏，下次想固定一個時段'),
  ('thanks', 5, '謝謝有人一直幫忙記錄，不然會忘記很多決定'),
  ('thanks', 6, '想改善的是測試太晚開始，現場才發現問題')
) as v(kind, n, body)
on conflict (kind, n) do update set body = excluded.body;

-- 名單、帳號、組別資料。已經有的帳號不重設密碼（切換情境時不會把人登出）
create or replace function lab.test_seed() returns void
language plpgsql volatile set search_path = '' as $$
declare
  v_wed text[] := array['王小明', '李小華', '張大同', '陳美玲', '林志明', '黃雅婷', '吳建宏', '劉佳穎', '蔡宗翰', '楊淑芬',
                        '許家豪', '鄭怡君', '謝承翰', '郭品妤', '洪俊傑', '曾郁婷', '邱冠宇', '廖婉婷', '賴柏翰', '周詩涵'];
  v_thu_only text[] := array['徐子軒', '孫語彤', '馬浩然', '朱心怡', '胡承恩', '高敏慧', '林子晴', '何冠廷', '羅宇辰', '宋佳慧',
                             '葉書豪', '潘思妤', '杜宏毅', '蕭雅文', '呂哲維', '江采潔', '范育誠', '沈依庭'];
  v_wed_g text[] := array['第1組：會呼吸的牆', '第2組：光的翻譯機', '第3組：慢慢郵局', '第4組：雨聲電台', '第5組：影子遊樂場'];
  v_thu_g text[] := array['第1組：風的形狀', '第2組：心跳遙控器', '第3組：隱形樂團', '第4組：時間販賣機', '第5組：海底電話亭', '第6組：城市回音', '第7組：摺疊星球'];
  v_all text[];
  v_name text;
  m record;
begin
  -- 名單：前 10 位兩堂都修
  delete from lab.roster r where true;
  insert into lab.roster (course, name_key, name, grp)
  select 'wed', lab.name_key(u.n), u.n, v_wed_g[((u.o - 1) % 5 + 1)::int] from unnest(v_wed) with ordinality as u(n, o);
  v_all := v_wed[1:10] || v_thu_only;
  insert into lab.roster (course, name_key, name, grp)
  select 'thu', lab.name_key(u.n), u.n, v_thu_g[(((u.o - 1) * 3) % 7 + 1)::int] from unnest(v_all) with ordinality as u(n, o);
  perform lab.ensure_student_accounts();
  for v_name in select a.name_key from lab.account a where a.role = 'student' and a.pw_hash is null loop
    perform lab.set_password(v_name, '0101');
  end loop;

  -- 業師：A～C 是週三，D～G 是週四；密碼 1001～1007（正式的是隨機 4 碼，這裡固定才方便測試）
  for m in select chr(64 + i) as ch, i from generate_series(1, 7) as i loop
    insert into lab.account (name_key, name, role) values (lab.name_key('業師' || m.ch), '業師' || m.ch, 'mentor') on conflict do nothing;
    if (select a.pw_hash is null from lab.account a where a.name_key = lab.name_key('業師' || m.ch)) then
      perform lab.set_password(lab.name_key('業師' || m.ch), (1000 + m.i)::text);
    end if;
    insert into lab.judge (name_key, course, home, judging)
    values (lab.name_key('業師' || m.ch), 'wed', m.i <= 3, true), (lab.name_key('業師' || m.ch), 'thu', m.i > 3, true)
    on conflict on constraint judge_pkey do update set home = excluded.home, judging = true, reopened = false;
  end loop;

  -- 老師、助理、來賓：來賓的名字是投資界名人的暱稱，密碼 4001 開始照順序
  for m in select x.role, x.name, x.pin from (values ('teacher', '測試老師', '2001'), ('staff', '測試助理', '3001')) as x(role, name, pin)
           union all
           select 'guest', g.name, (4000 + g.o)::text
           from unnest(array['巴菲特', '郭台銘', '祖克柏', '黃仁勳', '張忠謀', '蘇姿丰', '比爾蓋茲', '孫正義']) with ordinality as g(name, o) loop
    insert into lab.account (name_key, name, role) values (lab.name_key(m.name), m.name, m.role) on conflict do nothing;
    if (select a.pw_hash is null from lab.account a where a.name_key = lab.name_key(m.name)) then
      perform lab.set_password(lab.name_key(m.name), m.pin);
    end if;
  end loop;
  -- 測試助理負責放得獎卡片：登入後多一頁「得獎信封」
  update lab.account a set keeper = true, keeper_session = null where a.name_key = lab.name_key('測試助理');

  delete from lab.group_info gi where true;
  insert into lab.group_info (course, grp, slogan)
  select 'wed', v_wed_g[i], (array['讓牆壁跟著你一起深呼吸', '把手勢翻譯成一道光', '寫一封一年後才會到的信', '轉開收音機就開始下雨', '你的影子自己會玩'])[i] from generate_series(1, 5) i
  union all
  select 'thu', v_thu_g[i], (array['看見平常看不見的風', '你的心跳就是遙控器', '沒有樂器也能合奏', '投幣買回五分鐘', '拿起話筒聽見鯨魚', '對著街角說話，城市會回你', '把星球折進口袋'])[i] from generate_series(1, 7) i
  on conflict (course, grp) do update set slogan = excluded.slogan;
  -- 先帶進欄位讓各組確認的作品名稱；沒有列的組是找不到名稱的，要自己寫
  update lab.group_info gi set work_hint = x.work
  from (values ('wed', 4, '雨天不打烊'), ('thu', 1, '風的收藏室'), ('thu', 2, '怦然按鈕'), ('thu', 4, '五分鐘自動販賣機'), ('thu', 6, '對街角說話')) as x(course, n, work)
  where gi.course = x.course and gi.grp = (case x.course when 'wed' then v_wed_g else v_thu_g end)[x.n];

  delete from lab.material mt where true;
  insert into lab.material (course, grp, kind, title, url, body, pos)
  select r.course, r.grp, x.kind, x.title, x.url, x.body, x.pos
  from (select distinct course, grp from lab.roster) r
  cross join (values
    ('deck', '期末簡報（示範連結）', 'https://example.com/deck', '', 1),
    ('work', '作品影片（示範連結）', 'https://example.com/work', '', 1),
    ('home', '作業一：觀察一個互動裝置', 'https://example.com/hw1', '', 1),
    ('home', '作業二：互動流程草圖', 'https://example.com/hw2', '', 2),
    ('home', '期中原型影片', 'https://example.com/midterm', '', 3),
    ('feedback', '期中提報', '', '互動的起點不夠明顯，觀眾不知道要先做什麼。建議把第一個動作做得更大，等有反應再帶到第二步。', 1),
    ('feedback', '第 14 週 office hour', '', '感測器距離已經改善，接下來把聲音和畫面的時間對準，並準備斷線時的備用畫面。', 2)
  ) as x(kind, title, url, body, pos);

  -- 助教平常另外算的分數：故意留幾位沒有，看「待補」長什麼樣子
  delete from lab.extra_grade g where true;
  insert into lab.extra_grade (course, name_key, attendance, homework, personal)
  select r.course, r.name_key,
         case when r.course = 'wed' then 70 + get_byte(decode(md5(r.name_key || 'a'), 'hex'), 0) % 31 end,
         case when r.course = 'wed' and r.name <> '周詩涵' then 70 + get_byte(decode(md5(r.name_key || 'h'), 'hex'), 0) % 31 end,
         case when r.course = 'thu' and r.name <> '沈依庭' then 70 + get_byte(decode(md5(r.name_key || 'p'), 'hex'), 0) % 31 end
  from lab.roster r
  on conflict do nothing;
end
$$;

-- 假的投資走勢：分 steps 次下單，最後一點落在現在
create or replace function lab.test_invest(c text, upto int, steps int) returns void
language plpgsql volatile set search_path = '' as $$
declare
  v_order text[] := lab.present_order(c);
  s int;
  v_now timestamptz := now();
begin
  for s in 1..steps loop
    insert into lab.alloc as al (course, name_key, grp, amount)
    select t.course, t.name_key, t.g, t.amt from (
      select r.course, r.name_key, v_order[1 + floor(random() * upto)::int] as g, (1 + floor(random() * 3))::int * 50000 as amt, r.grp
      from lab.roster r where r.course = c and r.name not in ('王小明', '許家豪', '徐子軒') and random() < 0.45) t
    where t.g <> t.grp
      and (select coalesce(sum(a.amount), 0) from lab.alloc a where a.course = c and a.name_key = t.name_key) + t.amt <= 1000000
    on conflict on constraint alloc_pkey do update set amount = al.amount + excluded.amount;
    -- 不走 record_point：同一個交易的 now() 都一樣，會被合併成一點
    insert into lab.history (course, t, totals) values (c, v_now - make_interval(secs => (steps - s) * 100), lab.totals(c));
  end loop;
  insert into lab.presence (course, name_key) select c, r.name_key from lab.roster r where r.course = c and random() < 0.9 on conflict do nothing;
  insert into lab.presence (course, name_key) select c, a.name_key from lab.account a where a.role not in ('student', 'admin') on conflict do nothing;
end
$$;

-- 假的業師分數：upto＝已經上台的組數；partial＝最後一組只有一部分人評完
create or replace function lab.test_scores(c text, upto int, partial boolean) returns void
language plpgsql volatile set search_path = '' as $$
begin
  insert into lab.score (course, grp, name_key, creative, visual, experience, creative_at, visual_at, experience_at, updated_at)
  select c, u.g, a.name_key, x.v[1], x.v[2], x.v[3], w.at, w.at, w.at, w.at
  from unnest(lab.present_order(c)) with ordinality as u(g, o)
  cross join lab.account a
  cross join lateral (select now() - make_interval(mins => (upto - u.o)::int * 20 + 2) as at) w
  cross join lateral (select array(
    select greatest(50, least(100, (array[95, 85, 85, 85, 75, 75])[1 + get_byte(decode(md5(u.g || a.name_key || i), 'hex'), 0) % 6]
             + get_byte(decode(md5(u.g || i), 'hex'), 1) % 7 - 3)) from generate_series(1, 3) i) as v) x
  where a.role = 'mentor' and u.o <= upto
    and not (partial and u.o = upto and get_byte(decode(md5(a.name_key), 'hex'), 0) % 2 = 0);
end
$$;

-- 假的互評：測試帳號（王小明、許家豪、徐子軒）留白，其他人大多填完
create or replace function lab.test_peers(p_share numeric) returns void
language plpgsql volatile set search_path = '' as $$
declare
  r record;
  h int;
begin
  for r in select ro.* from lab.roster ro
           where ro.name not in ('王小明', '許家豪', '徐子軒')
             and get_byte(decode(md5(ro.name_key || ro.course || 'peer'), 'hex'), 0) < 256 * p_share loop
    h := get_byte(decode(md5(r.name_key || r.course), 'hex'), 0);
    insert into lab.peer_form (course, name_key, submitted_at, q_role, q_thanks)
    values (r.course, r.name_key, now() - make_interval(mins => 30 + h),
            (select t.body from lab.test_text t where t.kind = 'role' and t.n = 1 + h % 6),
            (select t.body from lab.test_text t where t.kind = 'thanks' and t.n = 1 + (h / 6) % 6))
    -- 切換情境的同時剛好有學生在存草稿：以假資料為準，不要整個失敗
    on conflict on constraint peer_form_pkey do update
      set draft = null, draft_at = null, submitted_at = excluded.submitted_at, q_role = excluded.q_role, q_thanks = excluded.q_thanks;
    insert into lab.peer_item (course, rater, target, join_in, discuss, deliver, note)
    select r.course, r.name_key, m.name_key,
           3 + get_byte(x.b, 0) % 3, 2 + get_byte(x.b, 1) % 4, 3 + get_byte(x.b, 2) % 3,
           case when m.name_key = r.name_key then '' else (select t.body from lab.test_text t where t.kind = 'note' and t.n = 1 + get_byte(x.b, 3) % 10) end
    from lab.roster m
    cross join lateral (select decode(md5(r.name_key || m.name_key || r.course), 'hex') as b) x
    where m.course = r.course and m.grp = r.grp
    on conflict do nothing;
  end loop;
end
$$;

-- 假的道具擺位
create or replace function lab.test_placement() returns void
language plpgsql volatile set search_path = '' as $$
begin
  delete from lab.placement p where true;
  delete from lab.placement_log l where true;
  -- 填好的四組，其中一組還沒決定作品名稱。王小明的週三那組已經有組員填了，週四那組還沒有人填，兩種樣子都能試
  insert into lab.placement (course, grp, work, code, lines, own, note, by_key, by_name, updated_at)
  select x.course, r.grp, x.work, x.code, x.lines, x.own, x.note, r.name_key, r.name, now() - make_interval(mins => x.ago)
  from (values
    ('wed', '黃雅婷', '深呼吸', '1', '["擺法：台前中間", "自備道具：離 LED 2.4 公尺，正中間，朝觀眾"]'::jsonb, '摺疊桌 1 張、手機架 2 支', '演示時需要一個插座', 95),
    ('wed', '張大同', '', '2', '["擺法：中間並排", "電視 1：離 LED 2.0 公尺，往燈板側 0.9 公尺，朝觀眾", "電視 2：離 LED 2.0 公尺，往講台側 0.9 公尺，朝觀眾", "鏡頭 1：架在電視 1 上面，跟著電視走", "鏡頭 2：架在電視 2 上面，跟著電視走"]'::jsonb, '', '', 70),
    ('wed', '吳建宏', '手語燈塔', '3', '["擺法：講台側", "電視：離 LED 1.9 公尺，往講台側 2.1 公尺，朝觀眾偏燈板側 75 度", "鏡頭：架在電視上面，跟著電視走"]'::jsonb, '地墊 1 張', '', 50),
    ('thu', '張大同', '口袋宇宙', '2', '["擺法：燈板側斜拍", "鏡頭：離 LED 1.4 公尺，往燈板側 2.2 公尺，朝觀眾偏講台側 45 度"]'::jsonb, '紙箱 3 個', '紙箱會先堆在後面', 30)
  ) as x(course, name, work, code, lines, own, note, ago)
  join lab.roster r on r.course = x.course and r.name = x.name;
  insert into lab.placement_log (at, course, grp, by_key, by_name, form)
  select p.updated_at, p.course, p.grp, p.by_key, p.by_name,
         jsonb_build_object('work', p.work, 'code', p.code, 'lines', p.lines, 'place', p.place, 'own', p.own, 'note', p.note)
  from lab.placement p;
end
$$;

-- 五種情境：peer 互評期間、live 提報現場、dark 暗盤倒數、break 中場休息、award 等著確認天使投資獎
create or replace function lab.test_scene(scene text) returns void
language plpgsql volatile set search_path = '' as $$
declare
  c text;
  v_order text[];
  v_start timestamptz;
  v_from timestamptz;
begin
  perform 1 from lab.course co order by co.course for update;
  perform 1 from lab.event e where e.id = 1 for update;
  -- 手機每 15 秒會回報到場：等進行中的寫完，換好情境前先不收新的
  lock table lab.presence in share row exclusive mode;
  delete from lab.alloc a where true;
  delete from lab.lot l where true;
  delete from lab.history h where true;
  delete from lab.presence p where true;
  delete from lab.score s where true;
  delete from lab.score_log s where true;
  delete from lab.peer_form f where true;
  delete from lab.peer_item i where true;
  delete from lab.peer_adjust a where true;
  update lab.course
     set phase = 'pending', opened_at = null, dark_at = null, dark_ends_at = null, closed_at = null, dark_history_id = null,
         closed_from = null, dark_left_ms = null, results = null, revealed = false, presenting = null, presenting_at = null,
         presented = '{}'::jsonb, angel = '[]'::jsonb, angel_revealed = false, angel_confirmed_at = null,
         god_revealed = false, envelopes = '{}'::jsonb
   where true;
  perform lab.test_seed();
  perform lab.test_placement();
  update lab.course set present_order = '["第4組：雨聲電台","第1組：會呼吸的牆","第5組：影子遊樂場","第2組：光的翻譯機","第3組：慢慢郵局"]'::jsonb where course = 'wed';
  update lab.course set present_order = '["第4組：時間販賣機","第7組：摺疊星球","第5組：海底電話亭","第2組：心跳遙控器","第1組：風的形狀","第3組：隱形樂團","第6組：城市回音"]'::jsonb where course = 'thu';
  update lab.config set active = 'wed', stage_mode = 'market', stage_step = 0 where id = 1;
  perform setseed(0.17);

  if scene = 'peer' then
    update lab.event set wed_start = '2027-01-14 13:05+08', thu_start = '2027-01-14 15:00+08' where id = 1;
    perform lab.test_peers(0.6);
  else
    perform lab.test_peers(0.85);
  end if;

  if scene = 'live' then
    -- 週三第 3 組正在演示：前兩組報告完了
    v_order := lab.present_order('wed');
    v_start := now() - interval '45 minutes';
    update lab.event set wed_start = v_start, thu_start = v_start + interval '115 minutes' where id = 1;
    update lab.course set phase = 'open', opened_at = v_start - interval '5 minutes' where course = 'wed';
    perform lab.test_invest('wed', 3, 20);
    update lab.course
       set presenting = v_order[3], presenting_at = now() - interval '4 minutes',
           presented = jsonb_build_object(v_order[1], lab.ms(v_start), v_order[2], lab.ms(v_start + interval '20 minutes'),
                                          v_order[3], lab.ms(now() - interval '4 minutes'))
     where course = 'wed';
    perform lab.test_scores('wed', 3, true);
    -- 業師A：第一組評完、第二組差一項、第三組還沒評
    update lab.score s set experience = null where s.course = 'wed' and s.name_key = '業師a' and s.grp = v_order[2];
    delete from lab.score s where s.course = 'wed' and s.name_key = '業師a' and s.grp = v_order[3];
  elsif scene = 'dark' then
    v_order := lab.present_order('wed');
    v_start := now() - interval '101 minutes';
    update lab.event set wed_start = v_start, thu_start = v_start + interval '115 minutes' where id = 1;
    update lab.course
       set phase = 'open', opened_at = v_start - interval '5 minutes',
           presented = (select jsonb_object_agg(u.g, lab.ms(v_start + make_interval(mins => (u.o - 1)::int * 20))) from unnest(v_order) with ordinality as u(g, o))
     where course = 'wed';
    perform lab.test_invest('wed', 5, 30);
    perform lab.test_scores('wed', 5, true);
    delete from lab.score s where s.course = 'wed' and s.name_key = '業師a' and s.grp = v_order[5];
    insert into lab.history (course, t, totals, mark) values ('wed', now(), lab.totals('wed'), 'dark');
    update lab.course set phase = 'dark', dark_at = now(), dark_ends_at = now() + make_interval(secs => (select cfg.dark_ms from lab.config cfg where cfg.id = 1) / 1000.0),
           dark_history_id = (select max(h.id) from lab.history h where h.course = 'wed')
     where course = 'wed';
  elsif scene = 'break' then
    -- VSAI 剛封盤，跨域 9 分鐘後開始
    v_order := lab.present_order('wed');
    v_start := now() - interval '106 minutes';
    update lab.event set wed_start = v_start, thu_start = v_start + interval '115 minutes' where id = 1;
    update lab.course
       set phase = 'open', opened_at = v_start - interval '5 minutes',
           presented = (select jsonb_object_agg(u.g, lab.ms(v_start + make_interval(mins => (u.o - 1)::int * 20))) from unnest(v_order) with ordinality as u(g, o))
     where course = 'wed';
    perform lab.test_invest('wed', 5, 30);
    perform lab.test_scores('wed', 5, false);
    perform lab.do_close('wed', now());
  elsif scene = 'award' then
    v_start := now() - interval '265 minutes';
    update lab.event set wed_start = v_start, thu_start = v_start + interval '115 minutes' where id = 1;
    foreach c in array array['wed', 'thu'] loop
      v_order := lab.present_order(c);
      v_from := v_start + case when c = 'thu' then interval '115 minutes' else interval '0' end;
      update lab.course
         set phase = 'open', opened_at = v_from - interval '5 minutes',
             presented = (select jsonb_object_agg(u.g, lab.ms(v_from + make_interval(mins => (u.o - 1)::int * 20))) from unnest(v_order) with ordinality as u(g, o))
       where course = c;
      perform lab.test_invest(c, array_length(v_order, 1), 30);
      perform lab.test_scores(c, array_length(v_order, 1), false);
      perform lab.do_close(c, now());
    end loop;
    -- 週三故意做成兩組同分，試「業師討論、助教確認」
    v_order := lab.present_order('wed');
    update lab.score s set creative = 95, visual = 90, experience = 95 where s.course = 'wed' and s.grp in (v_order[2], v_order[4]);
    update lab.score s set creative = 90, visual = 95, experience = 95 where s.course = 'wed' and s.grp = v_order[4];
    update lab.config set active = 'thu' where id = 1;
  end if;

  -- 測試版的互評期間跟著今天走：兩天前開放、五天後截止，隨時都能試。道具擺位四天後的中午截止
  update lab.event
     set peer_open_at = date_trunc('day', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei' - interval '2 days',
         peer_close_at = date_trunc('day', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei' + interval '6 days',
         -- 互評期間還在彩排；其他情境都是活動當天，正式評分已經開始
         break_at = null, end_at = null, placement_open = true,
         placement_close_at = date_trunc('day', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei' + interval '4 days 12 hours',
         official_at = case when scene <> 'peer' then wed_start - interval '10 minutes' end, test_mode = true
   where id = 1;
  perform lab.bump();
end
$$;

-- 後台「切換情境」按鈕：只有測試版（test_mode）能用
create or replace function public.lab_admin_test_scene(pw text, scene text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not lab.check_admin(pw) then return lab.admin_denied(); end if;
  if not coalesce((select e.test_mode from lab.event e where e.id = 1), false) then return lab.err('not_test', '這不是測試版'); end if;
  if scene is null or scene not in ('peer', 'live', 'dark', 'break', 'award') then return lab.err('bad_scene', '沒有這個情境'); end if;
  perform lab.test_scene(scene);
  return lab.admin_overview();
end
$$;

revoke all on all tables in schema lab from public;
revoke all on all functions in schema lab from public;
revoke all on function public.lab_admin_test_scene(text, text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    grant execute on function public.lab_admin_test_scene(text, text) to anon, authenticated;
  end if;
end
$$;
notify pgrst, 'reload schema';
