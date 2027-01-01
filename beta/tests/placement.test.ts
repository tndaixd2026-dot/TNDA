// 道具擺位：一組一份、同組都能改、有人先存就不蓋掉、助教看得到和關得掉
import { describe, expect, it } from 'vitest';
import { cleanWork, lacksWork, openingForm, pageGlobals, placementForm, placementText, placeLines, samePlacement, type AdminPlacement, type PlacementConflict, type PlacementForm, type PlacementState } from '../shared/placement.ts';
import { account, call, db, login, PW, reset, state, useInvestServer, type Err } from './kit.ts';

useInvestServer();

const ROSTER = [
  { name: '甲', course: 'wed' as const, group: '第一組：風箏' },
  { name: '乙', course: 'wed' as const, group: '第一組：風箏' },
  { name: '丙', course: 'wed' as const, group: '第四組：陀螺' },
  { name: '甲', course: 'thu' as const, group: '第二組：積木' },
  { name: '丁', course: 'thu' as const, group: '第二組：積木' },
  { name: '戊', course: 'thu' as const, group: '第三組：回音' },
];
const FORM: PlacementForm = { work: '放風箏的人', code: '2-0y1p6', lines: ['擺法：中間', '電視：離 LED 2.5 公尺'], place: '', own: '摺疊桌 1 張', note: '需要插座' };
const token = async (name: string) => (await login(name)).token!;
const load = async (name: string) => call<PlacementState & Err>('lab_placement', { token: await token(name) });
const save = async (name: string, course: string, form: unknown, base = 0) => call<PlacementState & PlacementConflict & Err>('lab_placement_save', { token: await token(name), course, form, base });
const admin = () => call<AdminPlacement & Err>('lab_admin_placement', { pw: PW });
const course = (s: PlacementState, c: string) => s.courses.find((x) => x.course === c)!;

describe('學生填', () => {
  it('一開始都沒有人填；兩堂都修的人看得到兩組，代號對得上 3D 圖', async () => {
    await reset({ roster: ROSTER });
    const s = await load('甲');
    expect(s.open).toBe(true);
    expect(s.courses.map((c) => [c.course, c.group, c.stage, c.saved])).toEqual([
      ['wed', '第一組：風箏', 'vsai-1', null],
      ['thu', '第二組：積木', 'cross-2', null],
    ]);
    expect((await state()).event).toMatchObject({ placementOpen: true, placementAt: 0 });
  });

  it('一個人填好，同組的人看得到是誰填的；別組看不到', async () => {
    await reset({ roster: ROSTER });
    const before = (await state()).version;
    const mine = course(await save('甲', 'wed', FORM), 'wed').saved!;
    expect(mine).toMatchObject({ ...FORM, by: '甲', mine: true });
    const pub = await state();
    expect(pub.version).toBeGreaterThan(before);
    expect(pub.event.placementAt).toBe(mine.at);
    expect(course(await load('乙'), 'wed').saved).toMatchObject({ ...FORM, by: '甲', mine: false, at: mine.at });
    expect(course(await load('丙'), 'wed').saved).toBeNull();
    // 公開的盤況沒有內容，也沒有姓名
    expect(JSON.stringify(pub)).not.toContain('摺疊桌');
  });

  it('看過別人那一份再改：換成新的，記得是誰改的', async () => {
    await reset({ roster: ROSTER });
    const first = course(await save('甲', 'wed', FORM), 'wed').saved!;
    const next = course(await save('乙', 'wed', { ...FORM, own: '' }, first.at), 'wed').saved!;
    expect(next).toMatchObject({ by: '乙', own: '', mine: true });
    expect(next.at).toBeGreaterThan(first.at);
    expect(course(await load('甲'), 'wed').saved).toMatchObject({ by: '乙', mine: false });
    // 改掉的那一份還留在紀錄裡
    const g = (await admin()).groups.find((x) => x.stage === 'vsai-1')!;
    expect(g.log.map((l) => [l.by, l.own])).toEqual([['乙', ''], ['甲', '摺疊桌 1 張']]);
  });

  it('填的時候組員先存了：不蓋掉，把組員那一份還回來；確定要換才存', async () => {
    await reset({ roster: ROSTER });
    await save('甲', 'wed', FORM);
    const clash = await save('乙', 'wed', { ...FORM, own: '乙的' });
    expect(clash.conflict).toBe(true);
    const theirs = course(clash.state, 'wed').saved!;
    expect(theirs).toMatchObject({ by: '甲', own: '摺疊桌 1 張' });
    expect(course(await load('甲'), 'wed').saved!.own).toBe('摺疊桌 1 張');
    expect(course(await save('乙', 'wed', { ...FORM, own: '乙的' }, theirs.at), 'wed').saved!.own).toBe('乙的');
  });

  it('同一秒一起存，只有一個人存得進去', async () => {
    await reset({ roster: ROSTER });
    await Promise.all([token('甲'), token('乙')]);
    const r = await Promise.all([save('甲', 'wed', FORM), save('乙', 'wed', { ...FORM, own: '乙的' })]);
    expect(r.filter((x) => x.conflict)).toHaveLength(1);
    expect((await admin()).groups.find((x) => x.stage === 'vsai-1')!.log).toHaveLength(1);
  });

  it('圖打不開，用文字寫也可以；兩樣都沒有就不能存', async () => {
    await reset({ roster: ROSTER });
    expect(course(await save('丙', 'wed', { code: null, lines: ['不會留'], place: ' 台前正中間 ', own: '', note: '' }), 'wed').saved).toMatchObject({ code: null, lines: [], place: '台前正中間' });
    expect((await save('甲', 'wed', { own: '桌子' })).error).toBe('incomplete');
    // 看不懂的代碼當作沒有
    for (const code of ['2-0y1p', '4', '<script>', 7, '2-0y1p6-0y1p6-0y1p6-0y1p6-0y1p6-0y1p6']) expect((await save('甲', 'wed', { ...FORM, code })).error, String(code)).toBe('incomplete');
    let at = 0;
    for (const code of ['0', '3', '1-abcde01234']) {
      const s = course(await save('丁', 'thu', { ...FORM, code }, at), 'thu').saved!;
      expect(s.code).toBe(code);
      at = s.at;
    }
    // 照圖擺的就不留文字寫的位置，免得兩邊講的不一樣
    expect(course(await save('丁', 'thu', { ...FORM, place: '門口' }, at), 'thu').saved).toMatchObject({ code: FORM.code, place: '' });
  });

  it('存進去了但沒收到回覆，再按一次也算存好，不會說是別台裝置存的，也不多記一筆', async () => {
    await reset({ roster: ROSTER });
    const first = course(await save('甲', 'wed', FORM), 'wed').saved!;
    const again = await save('甲', 'wed', FORM);
    expect(again.conflict).toBeUndefined();
    expect(course(again, 'wed').saved).toMatchObject({ by: '甲', at: first.at });
    // 組員打開沒有改就按儲存：還是甲填的
    expect(course(await save('乙', 'wed', FORM, first.at), 'wed').saved).toMatchObject({ by: '甲', mine: false, at: first.at });
    expect((await admin()).groups.find((x) => x.stage === 'vsai-1')!.log).toHaveLength(1);
  });

  it('填到一半被換到別組：不會存到新的那一組；只是改組名就照存', async () => {
    await reset({ roster: ROSTER });
    const theirs = course(await save('丙', 'wed', { ...FORM, own: '陀螺' }), 'wed').saved!;
    const mine = course(await save('甲', 'wed', { ...FORM, group: '第一組：風箏' }), 'wed').saved!;
    const set = (rows: typeof ROSTER) => call<Err & { errors?: string[] }>('lab_admin_roster', { pw: PW, entries: rows, apply: true });
    expect((await set(ROSTER.map((x) => (x.name === '乙' ? { ...x, group: '第四組：陀螺' } : x)))).errors).toEqual([]);
    const r = await save('乙', 'wed', { ...FORM, own: '風箏', group: '第一組：風箏' }, mine.at);
    expect([r.error, r.message]).toEqual(['group_moved', '你現在在「第四組：陀螺」，這一份是原本那一組的，沒有存進去']);
    // 沒說是哪一組的（舊的網頁）：時間對不上也不會蓋掉
    expect((await save('乙', 'wed', { ...FORM, own: '風箏' }, mine.at)).conflict).toBe(true);
    expect(course(await load('丙'), 'wed').saved).toMatchObject({ own: '陀螺', at: theirs.at });
    expect((await set(ROSTER.map((x) => (x.group === '第一組：風箏' ? { ...x, group: '第一組：大風箏' } : x)))).errors).toEqual([]);
    expect(course(await save('甲', 'wed', { ...FORM, own: '改', group: '第一組：風箏' }, mine.at), 'wed')).toMatchObject({ group: '第一組：大風箏', saved: { own: '改' } });
  });

  it('作品名稱：存好的給同組看；只留一行、去掉外面的《》；還沒決定可以先空著，之後再補', async () => {
    await reset({ roster: ROSTER });
    await db.pg.exec(`insert into lab.group_info (course, grp, work_hint) values ('wed', '第一組：風箏', '檔案上的名稱') on conflict (course, grp) do update set work_hint = excluded.work_hint`);
    const before = course(await load('甲'), 'wed');
    expect([before.hint, before.saved, openingForm(before).work]).toEqual(['檔案上的名稱', null, '檔案上的名稱']);
    // 太長的名稱先切好再帶入，和存起來的一樣
    await db.pg.exec(`update lab.group_info set work_hint = repeat('長', 40) where grp = '第一組：風箏'`);
    expect(course(await load('甲'), 'wed').hint).toBe('長'.repeat(30));
    await db.pg.exec(`update lab.group_info set work_hint = '檔案上的名稱' where grp = '第一組：風箏'`);
    // 帶入的只有那一組看得到，存了才算數
    expect(JSON.stringify(await load('丙'))).not.toContain('檔案上的名稱');
    expect(JSON.stringify(await state())).not.toContain('檔案上的名稱');
    expect((await admin()).works).toEqual({});

    const blank = course(await save('甲', 'wed', { ...FORM, work: '  ' }), 'wed');
    expect([blank.saved!.work, lacksWork(blank), openingForm(blank).work]).toEqual(['', true, '檔案上的名稱']);
    let at = blank.saved!.at;
    for (const [typed, kept] of [
      [' 《放風箏\n的　人》 ', '放風箏 的 人'],
      ['《上》與《下》', '上》與《下'],
      ['名'.repeat(50), '名'.repeat(30)],
      ['<b>A & B</b>', '<b>A & B</b>'],
    ]) {
      const s = course(await save('乙', 'wed', { ...FORM, work: typed }, at), 'wed').saved!;
      expect(s.work).toBe(kept);
      if (kept.length < 30) expect(cleanWork(typed)).toBe(kept);
      at = s.at;
    }
    // 改版前就打開的網頁沒有這一欄：填好的名稱留著
    const { work: _w, ...old } = FORM;
    const s = course(await save('甲', 'wed', { ...old, own: '改' }, at), 'wed').saved!;
    expect([s.work, s.own, s.by]).toEqual(['<b>A & B</b>', '改', '甲']);
    const a = await admin();
    expect(a.works).toEqual({ 'vsai-1': '<b>A & B</b>' });
    expect(a.groups.find((g) => g.stage === 'vsai-1')!.log.map((l) => l.work)).toEqual(['<b>A & B</b>', '<b>A & B</b>', '名'.repeat(30), '上》與《下', '放風箏 的 人', '']);
    // 名稱是公開的：大螢幕和業師的畫面都用得到
    const pub = await state();
    expect(pub.courses.wed.groups.map((g) => [g.id, g.work])).toEqual([['第一組：風箏', '<b>A & B</b>'], ['第四組：陀螺', '']]);
  });

  it('太長的會切掉，格式錯誤的擋下來', async () => {
    await reset({ roster: ROSTER });
    const s = course(await save('甲', 'wed', { ...FORM, own: '長'.repeat(900), note: 5, lines: [...Array(20).fill('行'.repeat(300)), 3] }), 'wed').saved!;
    expect([s.own.length, s.note, s.lines.length, s.lines[0].length]).toEqual([500, '', 10, 120]);
    for (const bad of [null, [], 'x', { ...FORM, own: '長'.repeat(30_000) }]) expect((await save('乙', 'wed', bad, 9e15)).error).toBe('bad_form');
  });

  it('不是自己的課、沒登入、不是學生都不行', async () => {
    await reset({ roster: ROSTER });
    expect((await save('丙', 'thu', FORM)).error).toBe('not_in_course');
    expect((await save('丙', 'fri', FORM)).error).toBe('bad_course');
    expect((await call<Err>('lab_placement', { token: 'x' })).error).toBe('bad_session');
    expect((await call<Err>('lab_placement_save', { token: 'x', course: 'wed', form: FORM, base: 0 })).error).toBe('bad_session');
    const guest = await account('來賓一', 'guest');
    expect((await call<Err>('lab_placement', { token: guest })).error).toBe('forbidden');
    expect((await call<Err>('lab_placement_save', { token: guest, course: 'wed', form: FORM, base: 0 })).error).toBe('forbidden');
  });
});

describe('助教', () => {
  it('看得到每一組，沒填的也列出來；要後台密碼', async () => {
    await reset({ roster: ROSTER });
    await save('丙', 'wed', { ...FORM, code: '1' });
    const a = await admin();
    expect(a.groups.map((g) => [g.stage, g.saved?.by ?? null])).toEqual([['vsai-1', null], ['vsai-4', '丙'], ['cross-2', null], ['cross-3', null]]);
    expect(a.codes).toEqual({ 'vsai-4': '1' });
    expect((await call<Err>('lab_admin_placement', { pw: 'x' })).error).toBeTruthy();
    expect((await call<Err>('lab_admin_placement_open', { pw: 'x', on_off: false })).error).toBeTruthy();
  });

  it('關掉以後學生只能看，再打開又能改', async () => {
    await reset({ roster: ROSTER });
    const first = course(await save('甲', 'wed', FORM), 'wed').saved!;
    expect((await call<AdminPlacement>('lab_admin_placement_open', { pw: PW, on_off: false })).open).toBe(false);
    expect((await state()).event.placementOpen).toBe(false);
    expect((await save('甲', 'wed', FORM, first.at)).error).toBe('placement_closed');
    expect(await load('乙')).toMatchObject({ open: false });
    expect(course(await load('乙'), 'wed').saved!.by).toBe('甲');
    await call('lab_admin_placement_open', { pw: PW, on_off: true });
    expect((await save('甲', 'wed', { ...FORM, note: '' }, first.at)).error).toBeUndefined();
  });

  it('到了截止時間自動停止收件；助教可以延長，過了再重新開放就不再自動截止', async () => {
    await reset({ roster: ROSTER });
    const first = course(await save('甲', 'wed', FORM), 'wed').saved!;
    const close = (until: unknown, pw = PW) => call<AdminPlacement & Err>('lab_admin_placement_close', { pw, until });
    const past = () => db.pg.exec(`update lab.event set placement_close_at = now() - interval '1 second' where id = 1`);
    expect((await state()).event.placementCloseAt).toBeNull();
    const at = Date.now() + 3600_000;
    expect((await close(at, 'x')).error).toBe('unauthorized');
    expect(await close(at)).toMatchObject({ open: true, closeAt: at });
    expect(await load('乙')).toMatchObject({ open: true, closeAt: at });
    expect((await state()).event).toMatchObject({ placementOpen: true, placementCloseAt: at });

    await past();
    expect((await state()).event.placementOpen).toBe(false);
    expect((await load('乙')).open).toBe(false);
    expect((await admin()).open).toBe(false);
    expect((await save('甲', 'wed', { ...FORM, note: '晚了' }, first.at)).error).toBe('placement_closed');
    for (const bad of [null, 0, Date.now() - 1000, 5_000_000_000_000]) expect((await close(bad)).error).toBe('bad_time');
    expect((await admin()).open).toBe(false);
    // 延長：關掉的也一起打開
    await call('lab_admin_placement_open', { pw: PW, on_off: false });
    expect(await close(at)).toMatchObject({ open: true, closeAt: at });
    expect((await save('甲', 'wed', { ...FORM, note: '延長了' }, first.at)).error).toBeUndefined();
    // 還沒到截止時間就關掉再打開：截止時間留著
    await call('lab_admin_placement_open', { pw: PW, on_off: false });
    expect(await call<AdminPlacement>('lab_admin_placement_open', { pw: PW, on_off: true })).toMatchObject({ open: true, closeAt: at });
    await past();
    expect(await call<AdminPlacement>('lab_admin_placement_open', { pw: PW, on_off: true })).toMatchObject({ open: true, closeAt: null });
  });

  it('改組名、改學生姓名：擺位跟著走', async () => {
    await reset({ roster: ROSTER });
    await save('甲', 'wed', FORM);
    const set = (rows: typeof ROSTER) => call<Err & { errors?: string[] }>('lab_admin_roster', { pw: PW, entries: rows, apply: true });
    const r = await set(ROSTER.map((x) => (x.group === '第一組：風箏' ? { ...x, group: '第一組：大風箏' } : x)));
    expect(r.errors).toEqual([]);
    expect((await admin()).groups.find((g) => g.stage === 'vsai-1')).toMatchObject({ group: '第一組：大風箏', saved: { by: '甲' } });
    expect((await set(ROSTER.map((x) => ({ ...x, group: x.group.replace('風箏', '大風箏'), name: x.name === '甲' ? '甲 → 甲一' : x.name })))).errors).toEqual([]);
    const g = (await admin()).groups.find((x) => x.stage === 'vsai-1')!;
    expect([g.saved!.by, g.log[0].by]).toEqual(['甲一', '甲一']);
  });

  it('組名和組員一起改，擺位對不到新的組：匯入前先提醒', async () => {
    await reset({ roster: ROSTER });
    await save('丁', 'thu', FORM);
    const rows = ROSTER.filter((x) => !(x.name === '丁')).map((x) => (x.group === '第二組：積木' ? { ...x, group: '第二組：新積木' } : x));
    const r = await call<{ errors: string[]; warnings: string[] }>('lab_admin_roster', { pw: PW, entries: rows, apply: false });
    expect(r.warnings).toContain('「第二組：積木」填好的道具擺位不會帶到新名單');
    const same = await call<{ errors: string[]; warnings: string[] }>('lab_admin_roster', { pw: PW, entries: ROSTER.map((x) => ({ ...x, group: x.group.replace('積木', '新積木') })), apply: false });
    expect(same.warnings.join()).not.toContain('道具擺位');
    // 兩組併成一組：只留得下一份，說清楚留哪一組的
    await save('甲', 'wed', FORM);
    await save('丙', 'wed', { ...FORM, own: '陀螺' });
    const one = ROSTER.map((x) => (x.course === 'wed' ? { ...x, group: '第一組：合併' } : x)).concat({ name: '己', course: 'wed', group: '第二組：新的' });
    const merged = await call<{ errors: string[]; warnings: string[] }>('lab_admin_roster', { pw: PW, entries: one, apply: true });
    expect(merged.errors).toEqual([]);
    expect(merged.warnings).toContain('「第一組：風箏」和「第四組：陀螺」併成「第一組：合併」，道具擺位只留「第一組：風箏」的');
    expect(course(await load('丙'), 'wed').saved).toMatchObject({ by: '甲', own: '摺疊桌 1 張' });
  });

  it('填好的代碼跟著 3D 頁面一起給；沒有姓名和文字', async () => {
    await reset({ roster: ROSTER });
    await call('lab_admin_page_save', { pw: PW, page: 'public', html: '<html><head></head>圖</html>' });
    await save('甲', 'thu', FORM);
    expect(await call('lab_preview_page', {})).toMatchObject({ html: '<html><head></head>圖</html>', picks: { 'cross-2': '2-0y1p6' }, works: { 'cross-2': '放風箏的人' } });
    await db.pg.exec('update lab.event set tv_scene = true where id = 1');
    await call('lab_admin_page_save', { pw: PW, page: 'tv', html: '<html><head></head>電視</html>' });
    expect(await call('lab_tv_page', {})).toMatchObject({ picks: { 'cross-2': '2-0y1p6' }, works: { 'cross-2': '放風箏的人' } });
    // 用文字寫的沒有代碼，圖上就用原本的擺法
    await save('丙', 'wed', { ...FORM, work: '陀螺儀', code: null, place: '台前' });
    const a = await admin();
    expect([a.codes, a.works]).toEqual([{ 'cross-2': '2-0y1p6' }, { 'cross-2': '放風箏的人', 'vsai-4': '陀螺儀' }]);
    expect(pageGlobals({ picks: a.codes, works: a.works })).toEqual({ PICKED: a.codes, WORKS: a.works });
    expect(pageGlobals({})).toEqual({ PICKED: {}, WORKS: {} });
  });
});

describe('整理成文字', () => {
  const saved = { ...FORM, by: '甲', at: Date.UTC(2027, 0, 4, 2, 5) };
  it('給助教貼到群組', () => {
    const text = placementText([
      { course: 'wed', group: '第一組：風箏', stage: 'vsai-1', saved, log: [] },
      { course: 'thu', group: '第二組：積木', stage: 'cross-2', saved: null, log: [] },
    ]);
    expect(text).toBe('作品名稱和道具擺位（1/2 組填好了）\n\nVSAI 第一組 風箏\n作品名稱：放風箏的人\n擺法：中間\n電視：離 LED 2.5 公尺\n自己帶的道具：摺疊桌 1 張\n補充：需要插座\n甲 1/4 10:05 填\n\n跨域 第二組 積木\n還沒填');
  });
  it('有代碼看翻好的文字，沒有就看自己寫的', () => {
    expect(placeLines(FORM)).toEqual(FORM.lines);
    expect(placeLines({ ...FORM, code: null, place: '台前\n\n靠右' })).toEqual(['台前', '靠右']);
    expect(samePlacement(placementForm(saved), FORM)).toBe(true);
    expect(samePlacement(FORM, { ...FORM, note: '' })).toBe(false);
  });
});
