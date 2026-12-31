// 道具擺位：一組一份、同組都能改、有人先存就不蓋掉、助教看得到和關得掉
import { describe, expect, it } from 'vitest';
import { placementForm, placementText, placeLines, samePlacement, type AdminPlacement, type PlacementConflict, type PlacementForm, type PlacementState } from '../shared/placement.ts';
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
const FORM: PlacementForm = { code: '2-0y1p6', lines: ['擺法：中間', '電視：離 LED 2.5 公尺'], place: '', own: '摺疊桌 1 張', note: '需要插座' };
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
    const r = await Promise.all([save('甲', 'wed', FORM), save('乙', 'wed', FORM)]);
    expect(r.filter((x) => x.conflict)).toHaveLength(1);
    expect((await admin()).groups.find((x) => x.stage === 'vsai-1')!.log).toHaveLength(1);
  });

  it('圖打不開，用文字寫也可以；兩樣都沒有就不能存', async () => {
    await reset({ roster: ROSTER });
    expect(course(await save('丙', 'wed', { code: null, lines: ['不會留'], place: ' 台前正中間 ', own: '', note: '' }), 'wed').saved).toMatchObject({ code: null, lines: [], place: '台前正中間' });
    expect((await save('甲', 'wed', { own: '桌子' })).error).toBe('incomplete');
    // 看不懂的代碼當作沒有
    for (const code of ['2-0y1p', '4', '<script>', 7, '2-0y1p6-0y1p6-0y1p6-0y1p6-0y1p6-0y1p6']) expect((await save('甲', 'wed', { ...FORM, code })).error, String(code)).toBe('incomplete');
    for (const code of ['0', '3', '1-abcde01234']) expect(course(await save('丁', 'thu', { ...FORM, code }, 9e15), 'thu').saved!.code).toBe(code);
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
    expect((await save('甲', 'wed', FORM, first.at)).error).toBeUndefined();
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

  it('填好的代碼跟著 3D 頁面一起給；沒有姓名和文字', async () => {
    await reset({ roster: ROSTER });
    await call('lab_admin_page_save', { pw: PW, page: 'public', html: '<html><head></head>圖</html>' });
    await save('甲', 'thu', FORM);
    expect(await call('lab_preview_page', {})).toMatchObject({ html: '<html><head></head>圖</html>', picks: { 'cross-2': '2-0y1p6' } });
    await db.pg.exec('update lab.event set tv_scene = true where id = 1');
    await call('lab_admin_page_save', { pw: PW, page: 'tv', html: '<html><head></head>電視</html>' });
    expect(await call('lab_tv_page', {})).toMatchObject({ picks: { 'cross-2': '2-0y1p6' } });
    // 用文字寫的沒有代碼，圖上就用原本的擺法
    await save('丙', 'wed', { ...FORM, code: null, place: '台前' });
    expect((await admin()).codes).toEqual({ 'cross-2': '2-0y1p6' });
  });
});

describe('整理成文字', () => {
  const saved = { ...FORM, by: '甲', at: Date.UTC(2027, 0, 4, 2, 5) };
  it('給助教貼到群組', () => {
    const text = placementText([
      { course: 'wed', group: '第一組：風箏', stage: 'vsai-1', saved, log: [] },
      { course: 'thu', group: '第二組：積木', stage: 'cross-2', saved: null, log: [] },
    ]);
    expect(text).toBe('道具擺位（1/2 組填好了）\n\nVSAI 第一組 風箏\n擺法：中間\n電視：離 LED 2.5 公尺\n自己帶的道具：摺疊桌 1 張\n補充：需要插座\n甲 1/4 10:05 填\n\n跨域 第二組 積木\n還沒填');
  });
  it('有代碼看翻好的文字，沒有就看自己寫的', () => {
    expect(placeLines(FORM)).toEqual(FORM.lines);
    expect(placeLines({ ...FORM, code: null, place: '台前\n\n靠右' })).toEqual(['台前', '靠右']);
    expect(samePlacement(placementForm(saved), FORM)).toBe(true);
    expect(samePlacement(FORM, { ...FORM, note: '' })).toBe(false);
  });
});
