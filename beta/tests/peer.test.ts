// 學生互評、各組資料、其他成績、匯出、名單改組名：用 PGlite 跑真正的 supabase/score.sql。
import { beforeEach, describe, expect, it } from 'vitest';
import type { AdminMaterials, AdminPeer, AdminPeerStudent, AdminScoring, EventInfo, ExportData, JudgeGroup, PeerForm, PeerRawForm, PeerState } from '../shared/score.ts';
import type { AdminOverview, CourseId, RosterEntry } from '../shared/types.ts';
import { missingCount } from '../src/ui/peer/store.ts';
import { account, call, db, invest, login, phase, PW, reset, state, useInvestServer, W, type Err } from './kit.ts';

useInvestServer();

const W1 = '第1組：牆';
const W2 = '第2組：光';
const T1 = '第1組：風';
const T2 = '第2組：心';
// 甲兩堂都修
const PEER_ROSTER: RosterEntry[] = [
  { name: '甲', course: 'wed', group: W1 },
  { name: '乙', course: 'wed', group: W1 },
  { name: '丙', course: 'wed', group: W1 },
  { name: '丁', course: 'wed', group: W2 },
  { name: '戊', course: 'wed', group: W2 },
  { name: '甲', course: 'thu', group: T1 },
  { name: '庚', course: 'thu', group: T1 },
  { name: '辛', course: 'thu', group: T2 },
];
const HOUR = 3600_000;

/** 互評期間：開放 openIn 小時後、截止 closeIn 小時後（負的＝已經過了） */
const period = (openIn: number, closeIn: number) =>
  db.pg.query(`update lab.event set peer_open_at = now() + make_interval(secs => $1), peer_close_at = now() + make_interval(secs => $2) where id = 1`, [
    openIn * 3600, closeIn * 3600,
  ]);
beforeEach(async () => {
  await reset({ roster: PEER_ROSTER });
  await period(-1, 1);
});

const token = async (name: string) => (await login(name)).token!;
const peer = async (name: string) => call<PeerState & Err>('lab_peer', { token: await token(name) });
const courseOf = (s: PeerState, c: CourseId) => s.courses.find((x) => x.course === c)!;
const draft = async (name: string, form: unknown, course = 'wed') =>
  call<{ course: string; draftAt: number } & Err>('lab_peer_draft', { token: await token(name), course, form });
const submit = async (name: string, form: unknown, course = 'wed') => call<PeerState & Err>('lab_peer_submit', { token: await token(name), course, form });
const adminPeer = () => call<AdminPeer>('lab_admin_peer', { pw: PW });
const student = async (name: string, c: CourseId = 'wed'): Promise<AdminPeerStudent> => (await adminPeer()).courses[c].find((x) => x.name === name)!;
/** 甲對第 1 組填的完整表單 */
const full = (over: Partial<PeerForm> = {}): PeerForm => ({
  scores: { 甲: [5, 5, 5], 乙: [4, 3, 5], 丙: [2, 1, 3] },
  notes: { 乙: '甲寫給乙的印象', 丙: '甲寫給丙的印象' },
  role: '甲負責程式',
  thanks: '甲想感謝大家',
  ...over,
});
async function mentorToken() {
  await call('lab_admin_judge_save', { pw: PW, name: '陳', courses: { wed: { home: true } }, password: 'abcd' });
  return (await call<{ token: string }>('lab_login', { name: '陳', password: 'abcd' })).token;
}

describe('填互評', () => {
  it('兩堂都修的人有兩份表單，互不影響；自己排第一個；只有週四計入學期成績', async () => {
    const s = await peer('甲');
    expect(s.courses.map((c) => [c.course, c.group, c.counted, c.members])).toEqual([
      ['wed', W1, false, [{ name: '甲', self: true }, { name: '丙', self: false }, { name: '乙', self: false }]],
      ['thu', T1, true, [{ name: '甲', self: true }, { name: '庚', self: false }]],
    ]);
    expect(courseOf(s, 'wed')).toMatchObject({ canEdit: true, draft: null, submitted: null, extended: false });
    expect((await submit('甲', full())).error).toBeUndefined();
    const thu = { scores: { 甲: [3, 3, 3], 庚: [1, 2, 3] }, notes: { 庚: '週四的印象' }, role: '週四的分工', thanks: '週四的感謝' };
    const after = await submit('甲', thu, 'thu');
    expect(courseOf(after, 'thu').submitted).toEqual(thu);
    expect(courseOf(after, 'wed').submitted).toEqual(full());
    expect((await peer('辛')).courses.map((c) => c.course)).toEqual(['thu']);
    expect((await submit('辛', thu, 'wed')).error).toBe('not_in_course');
  });

  it('草稿自動存：沒填完也可以、不算送出；亂塞的內容會被整理掉', async () => {
    const d = await draft('甲', {
      scores: { 甲: [5, null, 9], 乙: [4, '3', 2.5], 丁: [5, 5, 5], 路人: [1, 1, 1] },
      notes: { 甲: '寫給自己', 乙: '寫到一半', 丁: '別組的人', 丙: { x: 1 } },
      role: 123,
      extra: 'x',
    });
    expect(d.draftAt).toBeGreaterThan(0);
    const c = courseOf(await peer('甲'), 'wed');
    expect(c.submittedAt).toBeNull();
    expect(c.draftAt).toBe(d.draftAt);
    expect(c.draft).toEqual({
      scores: { 甲: [5, null, null], 乙: [4, null, null], 丙: [null, null, null] },
      notes: { 乙: '寫到一半', 丙: '' },
      role: '',
      thanks: '',
    });
    expect(await student('甲')).toMatchObject({ submittedAt: null, draftAt: d.draftAt });
    // 太長的文字截斷，不會整份存不進去
    await draft('甲', full({ role: '長'.repeat(1500) }));
    expect(courseOf(await peer('甲'), 'wed').draft!.role).toHaveLength(1000);
    for (const bad of [null, [], 'x', 5]) expect((await draft('甲', bad)).error).toBe('bad_form');
    expect((await draft('甲', full(), 'fri')).error).toBe('bad_course');
  });

  it('沒填完不能送出，並說明缺哪幾項；空白不算填', async () => {
    const r = await submit('甲', full({ scores: { 甲: [5, 5, 5], 乙: [4, null, 5] }, notes: { 乙: ' \n ', 丙: 'x' }, thanks: '　' }));
    expect(r.error).toBe('incomplete');
    expect(r.message).toContain('丙的三項評分');
    expect(r.message).toContain('乙的三項評分');
    expect(r.message).toContain('對乙的印象');
    const none = await submit('甲', {});
    expect(none.error).toBe('incomplete');
    expect(none.message).toMatch(/等 7 項$/);
    expect((await submit('甲', full({ scores: { ...full().scores, 乙: [4, 3, 6] } }))).error).toBe('incomplete');
    expect(await student('甲')).toMatchObject({ submittedAt: null });
    expect((await db.pg.query('select 1 from lab.peer_item')).rows).toEqual([]);
  });

  it('送出後草稿清掉；可以改了再送，整份換掉；改到一半的草稿不影響已送出的版本', async () => {
    await draft('甲', full({ role: '草稿' }));
    const first = courseOf(await submit('甲', full()), 'wed');
    expect(first).toMatchObject({ draft: null, draftAt: null });
    expect(first.submittedAt).toBeGreaterThan(0);
    await draft('甲', full({ scores: { ...full().scores, 乙: [1, 1, 1] }, role: '改到一半' }));
    const mid = courseOf(await peer('甲'), 'wed');
    expect(mid.submitted).toEqual(full());
    expect(mid.draft?.role).toBe('改到一半');
    expect((await student('乙')).score).toBe(90); // (4＋3＋5)/3＝4 → 90
    const next = full({ scores: { 甲: [1, 1, 1], 乙: [5, 5, 5], 丙: [5, 5, 5] }, role: '新的分工' });
    const again = courseOf(await submit('甲', next), 'wed');
    expect(again.submitted).toEqual(next);
    expect(again.submittedAt).toBeGreaterThanOrEqual(first.submittedAt!);
    expect((await student('乙')).score).toBe(100);
  });

  it('開放前不能填；截止後不能改；助教可以單獨替一個人延長、再取消', async () => {
    await period(1, 2);
    expect((await draft('甲', full())).message).toBe('互評還沒開放');
    expect(courseOf(await peer('甲'), 'wed').canEdit).toBe(false);
    await period(-2, 0.001);
    expect((await submit('甲', full())).error).toBeUndefined();
    await period(-2, -1);
    for (const r of [await draft('甲', full()), await submit('甲', full())]) {
      expect(r.error).toBe('peer_closed');
      expect(r.message).toContain('已經截止');
    }
    // 截止後還是看得到自己送出的內容
    expect(courseOf(await peer('甲'), 'wed')).toMatchObject({ canEdit: false, submitted: full() });

    const until = Date.now() + HOUR;
    const extend = (args: Record<string, unknown>) => call<AdminPeer & Err>('lab_admin_peer_extend', { pw: PW, course: 'wed', name: '乙', ...args });
    const ov = await extend({ until });
    expect(ov.courses.wed.find((x) => x.name === '乙')?.extendUntil).toBe(until);
    expect(courseOf(await peer('乙'), 'wed')).toMatchObject({ canEdit: true, extended: true, closeAt: until });
    const form = { scores: { 甲: [3, 3, 3], 乙: [3, 3, 3], 丙: [3, 3, 3] }, notes: { 甲: 'a', 丙: 'b' }, role: 'c', thanks: 'd' };
    expect((await submit('乙', form)).error).toBeUndefined();
    expect((await submit('丙', form)).error).toBe('peer_closed');
    await extend({ until: null });
    expect((await draft('乙', form)).error).toBe('peer_closed');
    expect((await extend({ until: -5 })).error).toBe('bad_event');
    expect((await extend({ name: '辛', until })).error).toBe('not_found');
    expect((await extend({ course: 'fri', until })).error).toBe('bad_course');
  });
});

describe('後台看得到填到哪裡，可以一次延長沒填完的人', () => {
  const left = async (name: string, c: CourseId = 'wed') => (await student(name, c)).progress;
  const rest = (args: Record<string, unknown> = {}) => call<AdminPeer & Err>('lab_admin_peer_extend_rest', { pw: PW, course: 'wed', until: Date.now() + 2 * HOUR, ...args });

  it('沒填、填到一半、填完沒送出、送出，項數和學生看到的一樣', async () => {
    expect(await left('甲')).toEqual({ total: 13, left: 13, people: ['甲', '丙', '乙'], ends: 2 });
    await draft('甲', full({ scores: { 甲: [5, 5, 5], 乙: [4, null, 5] }, notes: { 乙: '　\n', 丙: '寫好了' }, thanks: ' ' }));
    const form = courseOf(await peer('甲'), 'wed');
    const p = await left('甲');
    // 乙少一個分數和印象、丙少三個分數、少一題
    expect(p).toEqual({ total: 13, left: 6, people: ['丙', '乙'], ends: 1 });
    expect(p.left).toBe(missingCount(form.draft!, form.members));
    await draft('甲', full());
    expect(await left('甲')).toEqual({ total: 13, left: 0, people: [], ends: 0 });
    expect((await student('甲')).submittedAt).toBeNull();
    await submit('甲', full());
    expect(await left('甲')).toMatchObject({ left: 0 });
    // 送出後又改到一半：以送出的版本為準，不算沒填完
    await draft('甲', full({ role: '', scores: {} }));
    expect(await left('甲')).toMatchObject({ left: 0 });
    // 另一堂課分開算
    expect(await left('甲', 'thu')).toMatchObject({ total: 9, left: 9 });
  });

  it('送出後組裡多一個人：少評的那位列出來', async () => {
    await submit('甲', full());
    await call('lab_admin_roster', { pw: PW, entries: [...PEER_ROSTER, { course: 'wed', name: '新', group: W1 }], apply: true });
    expect(await left('甲')).toEqual({ total: 17, left: 4, people: ['新'], ends: 0 });
  });

  it('一次延長：只動還沒填完的人，填完的、已經延長到更晚的不動', async () => {
    await submit('甲', full());
    const late = Date.now() + 9 * HOUR;
    await call('lab_admin_peer_extend', { pw: PW, course: 'wed', name: '丙', until: late });
    await period(-2, -1);
    const until = Date.now() + 2 * HOUR;
    const after = await rest({ until });
    const of = (n: string) => after.courses.wed.find((x) => x.name === n)!.extendUntil;
    expect([of('甲'), of('乙'), of('丙')]).toEqual([null, until, late]);
    expect(after.courses.thu.every((x) => x.extendUntil === null)).toBe(true);
    expect(courseOf(await peer('乙'), 'wed')).toMatchObject({ canEdit: true, closeAt: until });
    expect(courseOf(await peer('甲'), 'wed').canEdit).toBe(false);
    // 日期選錯了：取消沒填完的人的延長，再重新選
    await call('lab_admin_peer_extend', { pw: PW, course: 'wed', name: '甲', until: late });
    await call('lab_admin_peer_extend', { pw: PW, course: 'thu', name: '甲', until: late });
    const undo = await rest({ until: null });
    expect(undo.courses.wed.map((x) => [x.name, x.extendUntil])).toEqual(undo.courses.wed.map((x) => [x.name, x.name === '甲' ? late : null]));
    expect(undo.courses.thu.find((x) => x.name === '甲')!.extendUntil).toBe(late);
    expect((await rest({ until })).courses.wed.find((x) => x.name === '丙')!.extendUntil).toBe(until);
  });

  it('時間、場次、密碼不對就不動', async () => {
    await period(-1, 3);
    for (const until of [-5, Date.now() - HOUR, Date.now() + HOUR, 4102444800001]) expect((await rest({ until })).error).toBe('bad_event');
    expect((await rest({ course: 'fri' })).error).toBe('bad_course');
    expect((await rest({ pw: 'x' })).error).toBeTruthy();
    expect((await adminPeer()).courses.wed.every((x) => x.extendUntil === null)).toBe(true);
  });
});

describe('兩台裝置同時填', () => {
  type Saved = { draftAt?: number; conflict?: boolean; state?: PeerState } & Err;
  const save = async (form: unknown, base: unknown) => call<Saved>('lab_peer_draft', { token: await token('甲'), course: 'wed', form, base });
  const role = async () => courseOf(await peer('甲'), 'wed').draft?.role;

  it('伺服器上有這台沒看過的內容：不存，回傳現在的樣子；看過最新的就照存', async () => {
    const phone = await save(full({ role: '手機' }), 0);
    expect(phone.conflict).toBeUndefined();
    const laptop = await save(full({ role: '筆電' }), phone.draftAt);
    expect(laptop.draftAt).toBeGreaterThan(phone.draftAt!);
    // 手機斷線時打的舊內容，恢復連線後才送出來
    for (const base of [phone.draftAt, 0]) {
      const r = await save(full({ role: '手機的舊內容' }), base);
      expect(Object.keys(r).sort()).toEqual(['conflict', 'state']);
      expect(r.conflict).toBe(true);
      const { now: _now, ...rest } = r.state!;
      expect(rest).toMatchObject({ courses: (await peer('甲')).courses });
      expect(courseOf(r.state!, 'wed')).toMatchObject({ draftAt: laptop.draftAt, draft: { role: '筆電' } });
    }
    // 合併之後帶著剛看到的版本再存
    expect((await save(full({ role: '合併' }), laptop.draftAt)).conflict).toBeUndefined();
    expect(await role()).toBe('合併');
  });

  it('另一台已經送出：也算比較新；不給 base（舊版網頁）照舊直接存', async () => {
    const d = await save(full({ role: '草稿' }), 0);
    const sent = courseOf(await submit('甲', full()), 'wed');
    const r = await save(full({ role: '舊草稿' }), d.draftAt);
    expect(r.conflict).toBe(true);
    expect(courseOf(r.state!, 'wed')).toMatchObject({ draft: null, submitted: full(), submittedAt: sent.submittedAt });
    expect((await save(full({ role: '送出後再改' }), sent.submittedAt)).conflict).toBeUndefined();
    expect((await draft('甲', full({ role: '沒給 base' }))).error).toBeUndefined();
    expect(await role()).toBe('沒給 base');
    // 沒填過的人有衝突檢查留下的空白列，不會被當成有草稿
    await call('lab_peer_draft', { token: await token('乙'), course: 'wed', form: 'x', base: 0 });
    expect(await student('乙')).toMatchObject({ submittedAt: null, draftAt: null });
  });
});

describe('互評成績', () => {
  it('組員給的平均換成 60～100，自評不算；沒送出的不算；沒人評是空的', async () => {
    await submit('甲', full()); // 乙 4,3,5；丙 2,1,3
    await submit('丙', { scores: { 甲: [5, 5, 5], 乙: [5, 4, 4], 丙: [5, 5, 5] }, notes: { 甲: 'x', 乙: 'y' }, role: 'r', thanks: 't' });
    await draft('乙', { scores: { 甲: [1, 1, 1], 丙: [1, 1, 1] } });
    // 乙：參與 4.5、討論 3.5、說到做到 4.5 → 平均 4.1667 → 50＋41.667＝91.67
    const b = await student('乙');
    expect(b).toMatchObject({ raters: 2, mates: 2, peer: [4.5, 3.5, 4.5], self: null, submittedAt: null });
    expect(b.score).toBeCloseTo(50 + (10 * 12.5) / 3, 6);
    // 甲：只有丙評（5,5,5）→ 100；自評 5,5,5 不影響
    expect(await student('甲')).toMatchObject({ raters: 1, mates: 2, peer: [5, 5, 5], self: [5, 5, 5], score: 100 });
    // 丙：甲評 2,1,3 → 平均 2 → 70，丙的自評滿分不影響
    expect(await student('丙')).toMatchObject({ raters: 1, peer: [2, 1, 3], self: [5, 5, 5], score: 70 });
    expect(await student('丁')).toMatchObject({ raters: 0, mates: 1, peer: null, self: null, score: null, adjusted: null });
  });

  it('助教調整：要寫原因、0～100；系統算的分數留著，可以取消調整', async () => {
    await submit('甲', full());
    const adjust = (args: Record<string, unknown>) => call<AdminPeer & Err>('lab_admin_peer_adjust', { pw: PW, course: 'wed', name: '乙', ...args });
    expect((await adjust({ score: 88.456, reason: ' 有補交 ' })).courses.wed.find((x) => x.name === '乙')).toMatchObject({
      score: 90, adjusted: 88.46, reason: '有補交',
    });
    expect(await student('乙', 'wed')).toMatchObject({ adjusted: 88.46 });
    expect((await adjust({ score: 101, reason: 'x' })).error).toBe('bad_value');
    expect((await adjust({ score: -1, reason: 'x' })).error).toBe('bad_value');
    expect((await adjust({ score: 80, reason: '  ' })).error).toBe('no_reason');
    expect((await adjust({ name: '路人', score: 80, reason: 'x' })).error).toBe('not_found');
    expect((await adjust({ score: null })).courses.wed.find((x) => x.name === '乙')).toMatchObject({ score: 90, adjusted: null, reason: null });
  });

  it('換組之後，和舊組員之間的互評不再計算', async () => {
    await submit('甲', full());
    const moved = PEER_ROSTER.map((r) => (r.name === '乙' && r.course === 'wed' ? { ...r, group: W2 } : r));
    await call('lab_admin_roster', { pw: PW, entries: moved, apply: true });
    expect(await student('乙')).toMatchObject({ group: W2, raters: 0, score: null });
    expect(await student('丙')).toMatchObject({ raters: 1, score: 70 });
  });
});

describe('業師看互評', () => {
  it('看得到整理過的結果，看不到是誰寫的；學生、後台原始內容分開', async () => {
    await submit('甲', full());
    await submit('丙', { scores: { 甲: [5, 5, 5], 乙: [5, 4, 4], 丙: [5, 5, 5] }, notes: { 甲: '丙寫給甲的印象', 乙: '丙寫給乙的印象' }, role: '丙負責設計', thanks: '丙想改善時間' });
    const t = await mentorToken();
    const g = await call<JudgeGroup & Err>('lab_judge_group', { token: t, course: 'wed', grp: W1 });
    expect(g).toMatchObject({ course: 'wed', group: W1, counted: false });
    expect(g.members.map((m) => m.name)).toEqual(['丙', '乙', '甲']);
    const b = g.members.find((m) => m.name === '乙')!;
    expect(b).toMatchObject({ submitted: false, raters: 2, mates: 2, peer: [4.5, 3.5, 4.5], self: null, role: '' });
    expect([...b.notes].sort()).toEqual(['丙寫給乙的印象', '甲寫給乙的印象'].sort());
    expect([...g.thanks].sort()).toEqual(['丙想改善時間', '甲想感謝大家'].sort());
    // 沒有任何欄位可以對應到作者
    for (const m of g.members) expect(Object.keys(m).sort()).toEqual(['mates', 'name', 'notes', 'peer', 'raters', 'role', 'self', 'submitted']);
    expect(g.members.find((m) => m.name === '甲')).toMatchObject({ role: '甲負責程式', self: [5, 5, 5], notes: ['丙寫給甲的印象'] });
    expect(JSON.stringify(g)).not.toMatch(/rater"|author|from|submittedAt/);
    // 只存了草稿的內容不會給業師看
    await draft('乙', { scores: {}, notes: { 甲: '乙的草稿' }, role: '乙的草稿分工', thanks: '乙的草稿感謝' });
    expect(JSON.stringify(await call('lab_judge_group', { token: t, course: 'wed', grp: W1 }))).not.toContain('草稿');
    expect((await call<Err>('lab_judge_group', { token: t, course: 'wed', grp: T1 })).error).toBe('unknown_group');
    expect((await call<Err>('lab_judge_group', { token: t, course: 'fri', grp: W1 })).error).toBe('bad_course');
    expect((await call<JudgeGroup>('lab_judge_group', { token: t, course: 'thu', grp: T1 })).counted).toBe(true);
    // 其他學生看自己的互評頁：沒有別人寫的內容
    expect(JSON.stringify(await peer('乙'))).not.toMatch(/甲寫給|丙寫給|感謝大家|改善時間/);
    // 後台原始內容有作者
    const raw = await call<{ course: string; forms: PeerRawForm[] }>('lab_admin_peer_raw', { pw: PW, course: 'wed' });
    expect(raw.forms.map((f) => f.rater)).toEqual(['丙', '甲']);
    const jia = raw.forms[1];
    expect(jia).toMatchObject({ group: W1, role: '甲負責程式', thanks: '甲想感謝大家' });
    expect(jia.items[0]).toEqual({ target: '甲', self: true, scores: [5, 5, 5], note: '' });
    expect(jia.items.slice(1)).toContainEqual({ target: '乙', self: false, scores: [4, 3, 5], note: '甲寫給乙的印象' });
    expect((await call<Err>('lab_admin_peer_raw', { pw: PW, course: 'x' })).error).toBe('bad_course');
  });
});

describe('名單改組名', () => {
  const scoreAll = async (t: string, grp: string, v: number) => {
    for (const item of ['creative', 'visual', 'experience']) await call('lab_judge_save', { token: t, course: 'wed', grp, item, value: v });
  };
  const rename = (from: string, to: string, course: CourseId = 'wed') =>
    PEER_ROSTER.map((r) => (r.course === course && r.group === from ? { ...r, group: to } : r));
  type RosterResult = { ok: boolean; applied: boolean; errors: string[]; warnings: string[]; dropped: { name: string; reason: string }[] };

  it('分數、分數紀錄、各組資料、slogan、上台順序都跟著新組名搬', async () => {
    const t = await mentorToken();
    await scoreAll(t, W1, 81);
    await scoreAll(t, W2, 72);
    await call('lab_admin_material_save', { pw: PW, course: 'wed', grp: W1, items: [{ kind: 'work', title: '作品', url: 'https://example.com/a' }] });
    await call('lab_admin_group', { pw: PW, course: 'wed', grp: W1, slogan: '一起呼吸' });
    await call('lab_admin_order', { pw: PW, course: 'wed', groups: [W2, W1] });
    const NEW = '第1組：會呼吸的牆';
    const r = await call<RosterResult>('lab_admin_roster', { pw: PW, entries: rename(W1, NEW), apply: true });
    expect(r).toMatchObject({ applied: true, errors: [] });
    const s = await call<AdminScoring>('lab_admin_scoring', { pw: PW });
    expect(s.courses.wed.groups.map((g) => [g.group, g.angelAvg])).toEqual([[W2, 72], [NEW, 81]]);
    expect((await db.pg.query('select distinct grp from lab.score_log order by 1')).rows).toHaveLength(2);
    const m = await call<AdminMaterials>('lab_admin_materials', { pw: PW });
    expect(m.wed.find((x) => x.group === NEW)?.items[0].title).toBe('作品');
    const ov = await call<AdminOverview>('lab_admin_overview', { pw: PW });
    expect(ov.groupInfo.wed.find((g) => g.group === NEW)?.slogan).toBe('一起呼吸');
    // 週四同名的事不受影響
    expect(ov.courses.thu.groups).toEqual([T1, T2]);
  });

  it('台上的組改名：還在台上、投它一樣有時段加權；報告過的紀錄、手動選的得獎組、已經投的錢和走勢都跟著改', async () => {
    const NEW = '第1組：會呼吸的牆';
    await phase('wed', 'open');
    await invest('丁', W1, 20 * W);
    await call('lab_admin_present', { pw: PW, course: 'wed', grp: W1 });
    await invest('丁', W1, 30 * W); // 多投的 10 萬是簡報時段 ×1.4
    await call('lab_admin_angel', { pw: PW, course: 'wed', groups: [W1] });
    const before = (await state()).courses.wed;
    const p = await call<RosterResult>('lab_admin_roster', { pw: PW, entries: rename(W1, NEW) });
    expect([p.ok, p.dropped, p.warnings]).toEqual([true, [], []]);
    await call('lab_admin_roster', { pw: PW, entries: rename(W1, NEW), apply: true });
    const after = (await state()).courses.wed;
    expect(after.presenting).toEqual({ group: NEW, startedAt: before.presenting!.startedAt });
    expect(after.presented).toEqual({ [NEW]: before.presented[W1] });
    expect(after.groups.map((g) => [g.id, g.total])).toEqual([[NEW, 34 * W], [W2, 0]]);
    expect((await call<AdminOverview>('lab_admin_overview', { pw: PW })).courses.wed.angel).toEqual([NEW]);
    const { rows } = await db.pg.query<{ totals: Record<string, number> }>(`select totals from lab.history where course = 'wed'`);
    for (const h of rows) expect(Object.keys(h.totals).sort()).toEqual([NEW, W2].sort());
    // 撤回再投：lot 還是接著原本的，沒有多出來
    expect((await invest('丁', NEW, 20 * W)).courses.wed).toMatchObject({ alloc: { [NEW]: 20 * W }, weighted: { [NEW]: 20 * W } });
    expect((await invest('丁', NEW, 30 * W)).courses.wed?.weighted).toEqual({ [NEW]: 34 * W });
  });

  it('台上的組整組不見（沒有對應的新組名）：停止計時，不會留著一個不存在的組', async () => {
    await call('lab_admin_present', { pw: PW, course: 'wed', grp: W1 });
    await call('lab_admin_angel', { pw: PW, course: 'wed', groups: [W2, W1] });
    const split = PEER_ROSTER.map((r) => (r.course !== 'wed' || r.group !== W1 ? r : { ...r, group: `新${r.name}` }));
    expect((await call<RosterResult>('lab_admin_roster', { pw: PW, entries: split, apply: true })).applied).toBe(true);
    expect((await state()).courses.wed.presenting).toBeNull();
    expect((await call<AdminOverview>('lab_admin_overview', { pw: PW })).courses.wed.angel).toEqual([W2]);
  });

  it('兩組併成一組：上台順序只留前面那個位置，之後照樣能存；投資相加；兩組都有分數會先提醒', async () => {
    const W3 = '第3組：雨';
    const roster: RosterEntry[] = [...PEER_ROSTER, { name: '己', course: 'wed', group: W3 }, { name: '壬', course: 'wed', group: W3 }];
    await call('lab_admin_roster', { pw: PW, entries: roster, apply: true });
    await call('lab_admin_order', { pw: PW, course: 'wed', groups: [W3, W1, W2] });
    const t = await mentorToken();
    await scoreAll(t, W2, 72);
    await scoreAll(t, W3, 90);
    await phase('wed', 'open');
    await invest('甲', W2, 10 * W);
    await invest('甲', W3, 5 * W);
    const NEW = '第2組：合併';
    const merged = roster.map((r) => (r.course === 'wed' && r.group !== W1 ? { ...r, group: NEW } : r));
    const p = await call<RosterResult>('lab_admin_roster', { pw: PW, entries: merged });
    expect(p.warnings).toEqual([`「${W3}」和「${W2}」併成「${NEW}」，同一位業師的分數只留「${W3}」的`]);
    expect((await call<RosterResult>('lab_admin_roster', { pw: PW, entries: merged, apply: true })).applied).toBe(true);
    const s = await state();
    expect(s.event.orders.wed).toEqual([NEW, W1]);
    expect(s.courses.wed.groups.find((g) => g.id === NEW)?.total).toBe(15 * W);
    const sc = await call<AdminScoring>('lab_admin_scoring', { pw: PW });
    expect(sc.courses.wed.groups.map((g) => [g.group, g.angelAvg])).toEqual([[NEW, 90], [W1, null]]);
    expect((await call<Err>('lab_admin_order', { pw: PW, course: 'wed', groups: s.event.orders.wed })).error).toBeUndefined();
    // 舊資料裡已經有重複的：讀的時候也只算一次
    await db.pg.query(`update lab.course set present_order = $1 where course = 'wed'`, [JSON.stringify([W1, NEW, W1])]);
    expect((await state()).event.orders.wed).toEqual([W1, NEW]);
  });

  it('改組名時少數人換組也對得到（過半數）；整組不見就擋下，預覽時就會說', async () => {
    const t = await mentorToken();
    await scoreAll(t, W1, 81);
    const NEW = '第1組：新名字';
    // 丙換去第 2 組，甲、乙留在改名後的組 → 三分之二，搬過去
    const minor = rename(W1, NEW).map((r) => (r.name === '丙' ? { ...r, group: W2 } : r));
    expect((await call<RosterResult>('lab_admin_roster', { pw: PW, entries: minor, apply: true })).applied).toBe(true);
    expect((await call<AdminScoring>('lab_admin_scoring', { pw: PW })).courses.wed.groups[0]).toMatchObject({ group: NEW, angelAvg: 81 });
    // 甲、乙分到兩個新組：沒有過半，找不到對應
    const split = PEER_ROSTER.map((r) => (r.course !== 'wed' ? r : r.name === '甲' ? { ...r, group: 'A' } : r.name === '乙' ? { ...r, group: 'B' } : { ...r, group: W2 }));
    for (const apply of [false, true]) {
      const bad = await call<RosterResult>('lab_admin_roster', { pw: PW, entries: split, apply });
      expect(bad).toMatchObject({ ok: false, applied: false });
      expect(bad.errors.join()).toContain(`「${NEW}」已經有業師分數`);
    }
    expect((await call<AdminScoring>('lab_admin_scoring', { pw: PW })).courses.wed.groups[0]).toMatchObject({ group: NEW, angelAvg: 81 });
  });

  it('按過又清掉的分數不會擋名單', async () => {
    const t = await mentorToken();
    await call('lab_judge_save', { token: t, course: 'wed', grp: W1, item: 'visual', value: 80 });
    const split = PEER_ROSTER.map((r) => (r.course !== 'wed' || r.group !== W1 ? r : { ...r, group: `新${r.name}` }));
    const preview = () => call<RosterResult>('lab_admin_roster', { pw: PW, entries: split });
    expect((await preview()).ok).toBe(false);
    await call('lab_judge_save', { token: t, course: 'wed', grp: W1, item: 'visual', value: null });
    expect((await preview()).ok).toBe(true);
  });
});

describe('名單改學生姓名', () => {
  type RosterResult = { ok: boolean; applied: boolean; errors: string[]; warnings: string[]; entries: RosterEntry[]; dropped: { name: string; reason: string }[] };
  const imp = (entries: { name: string; course: string; group: string }[], apply = false) => call<RosterResult>('lab_admin_roster', { pw: PW, entries, apply });
  /** 把一個人的名字（可以是「舊→新」）換掉 */
  const as = (old: string, text: string, course?: CourseId) => PEER_ROSTER.map((r) => (r.name === old && (!course || r.course === course) ? { ...r, name: text } : r));

  it('直接改：預覽提醒他已經有互評，並教怎麼一起搬；沒有資料的人不囉嗦', async () => {
    await submit('甲', full());
    await call('lab_admin_grades_save', { pw: PW, course: 'wed', entries: [{ name: '乙', homework: 88 }], apply: true });
    expect((await imp(as('乙', '乙改'))).warnings).toEqual([
      '「乙」已經有互評、個人成績，改名後對不上。和「乙改」是同一個人的話，姓名寫成「乙→乙改」再匯入，資料會一起搬過去',
    ]);
    // 甲修兩堂課、兩堂的資料不一樣：同一個人只提醒一次
    await call('lab_admin_grades_save', { pw: PW, course: 'thu', entries: [{ name: '甲', personal: 70 }], apply: true });
    expect((await imp(as('甲', '甲改'))).warnings).toEqual([
      '「甲」已經有互評、個人成績，改名後對不上。和「甲改」是同一個人的話，姓名寫成「甲→甲改」再匯入，資料會一起搬過去',
    ]);
    // 丁沒有互評，但有密碼
    expect((await imp(as('丁', '丁改'))).warnings).toEqual(['「丁」換成了「丁改」。是同一個人的話，姓名寫成「丁→丁改」再匯入，密碼才會一起搬過去']);
    // 兩個人同時換：不猜是誰改名，只說誰的資料不會採計
    const two = await imp(as('乙', '新一').map((r) => (r.name === '丙' ? { ...r, name: '新二' } : r)));
    expect(two.warnings).toEqual([
      'VSAI（週三）的新名單沒有「丙」，他的互評不會採計',
      'VSAI（週三）的新名單沒有「乙」，他的互評、個人成績不會採計',
    ]);
    // 同一組少一個人（退選）
    expect((await imp(PEER_ROSTER.filter((r) => r.name !== '乙'))).warnings).toEqual(['VSAI（週三）的新名單沒有「乙」，他的互評、個人成績不會採計']);
    // 換組
    expect((await imp(PEER_ROSTER.map((r) => (r.name === '甲' && r.course === 'wed' ? { ...r, group: W2 } : r)))).warnings).toEqual([
      `「甲」換到「${W2}」，之前送出的互評要重填`,
    ]);
    expect((await imp(PEER_ROSTER)).warnings).toEqual([]);
  });

  it('寫成「舊→新」：密碼、登入、互評、草稿、成績、投資都跟著搬，兩堂課一起', async () => {
    await submit('甲', full());
    await submit('丙', { scores: { 甲: [5, 5, 5], 乙: [5, 4, 4], 丙: [5, 5, 5] }, notes: { 甲: 'x', 乙: 'y' }, role: 'r', thanks: 't' });
    await draft('乙', { scores: { 甲: [3, 4, null] }, notes: { 甲: '乙寫到一半' } });
    await draft('庚', { scores: { 甲: [1, 2, 3], 庚: [4, 4, 4] }, notes: { 甲: '庚寫給甲' } }, 'thu');
    await call('lab_admin_peer_adjust', { pw: PW, course: 'wed', name: '甲', score: 77, reason: '補交' });
    await call('lab_admin_grades_save', { pw: PW, course: 'thu', entries: [{ name: '甲', personal: 66 }], apply: true });
    await phase('wed', 'open');
    await invest('甲', W2, 30 * W);
    const old = await token('甲');
    // 正確的名字先被建成來賓、登入過，還投了錢
    const g = { token: await account('甲乙') };
    await call('lab_invest', { token: g.token, course: 'wed', grp: W2, amount: 99 * W });

    const list = as('甲', '甲 → 甲乙');
    const p = await imp(list);
    expect(p).toMatchObject({ ok: true, applied: false, errors: [], warnings: [], dropped: [] });
    expect(p.entries.filter((e) => e.name === '甲乙')).toHaveLength(2);
    expect((await call<{ name: string }>('lab_me', { token: old })).name).toBe('甲'); // 預覽不會改資料
    expect((await imp(list, true)).applied).toBe(true);

    const me = await call<{ name: string; role: string; courses: Record<string, { alloc: unknown }> }>('lab_me', { token: old });
    expect(me).toMatchObject({ name: '甲乙', role: 'student', courses: { wed: { alloc: { [W2]: 30 * W } }, thu: { alloc: {} } } });
    expect((await call<Err>('lab_me', { token: g.token })).error).toBe('bad_session');
    expect((await call<Err>('lab_login', { name: '甲乙', password: '0101' })).error).toBeUndefined();
    expect((await call<Err>('lab_login', { name: '甲', password: '0101' })).error).toBe('not_in_roster');
    expect((await state()).courses.wed.groups.find((x) => x.id === W2)?.total).toBe(30 * W);

    const named = (f: PeerForm): PeerForm => JSON.parse(JSON.stringify(f).replace(/"甲":/g, '"甲乙":')) as PeerForm;
    const mine = await call<PeerState>('lab_peer', { token: old });
    expect(courseOf(mine, 'wed').submitted).toEqual(named(full()));
    expect(await student('甲乙')).toMatchObject({ raters: 1, self: [5, 5, 5], score: 100, adjusted: 77 });
    expect((await student('乙')).raters).toBe(2);
    expect(courseOf(await peer('乙'), 'wed').draft).toMatchObject({ scores: { 甲乙: [3, 4, null] }, notes: { 甲乙: '乙寫到一半' } });
    expect(courseOf(await peer('庚'), 'thu').draft).toMatchObject({ scores: { 甲乙: [1, 2, 3], 庚: [4, 4, 4] }, notes: { 甲乙: '庚寫給甲' } });
    const x = await call<ExportData>('lab_admin_export', { pw: PW });
    expect(x.extra.thu['甲乙'].personal).toBe(66);
    // 舊名字在任何一張表都不剩
    const { rows } = await db.pg.query<{ t: string; c: string }>(`select c.table_name as t, c.column_name as c from information_schema.columns c
      where c.table_schema = 'lab' and c.column_name in ('name_key', 'rater', 'target')`);
    expect(rows.length).toBeGreaterThan(12);
    for (const { t, c } of rows) expect([t, (await db.pg.query(`select 1 from lab.${t} where ${c} = '甲'`)).rows]).toEqual([t, []]);
  });

  it('只匯入一堂、只寫一次也可以：另一堂的名單一起改；半形箭頭也認得', async () => {
    const wedOnly = as('甲', '甲->甲乙').filter((r) => r.course === 'wed');
    expect((await imp(wedOnly, true)).applied).toBe(true);
    expect((await call<AdminOverview>('lab_admin_overview', { pw: PW })).roster.filter((r) => r.name === '甲乙').map((r) => r.course)).toEqual(['wed', 'thu']);
    expect((await imp(as('甲', '甲乙'))).warnings).toEqual([]);
  });

  it('寫錯會擋下：名單沒有舊名字、新名字已經有人用、另一堂還是舊名字、有一場已經封盤', async () => {
    const errorsOf = async (list: { name: string; course: string; group: string }[]) => {
      const r = await imp(list, true);
      expect(r).toMatchObject({ ok: false, applied: false });
      return r.errors;
    };
    expect(await errorsOf(as('乙', '乙乙→乙改'))).toEqual(['第 2 筆：現在的名單沒有「乙乙」，不能改名成「乙改」']);
    expect(await errorsOf(as('乙', '乙→丁'))).toContain('第 2 筆：現在的名單已經有「丁」，不能把「乙」改成同一個名字');
    expect(await errorsOf(as('甲', '甲→甲乙', 'wed'))).toEqual(['「甲」在跨域（週四）還是舊名字，兩堂都要改成「甲乙」']);
    expect(await errorsOf(as('乙', '乙→'))).toEqual(['第 2 筆：姓名是空的']);
    const twice = as('甲', '甲→甲一', 'wed').map((r) => (r.name === '甲' ? { ...r, name: '甲→甲二' } : r));
    expect(await errorsOf(twice)).toEqual(['第 6 筆：「甲」改名的寫法前後不一樣']);
    // 只差大小寫、空白：不算改名
    expect((await imp(as('乙', '乙→ 乙 '))).errors).toEqual([]);
    await phase('thu', 'open');
    await phase('thu', 'close');
    expect(await errorsOf(as('甲', '甲→甲乙').filter((r) => r.course === 'wed'))).toEqual(['第 1 筆：「甲」有一場已經封盤，結果已凍結，不能改名']);
  });

  it('和業師同名：評過分的擋下，還沒評分的先提醒', async () => {
    const t = await mentorToken(); // 業師「陳」
    const list = [...PEER_ROSTER, { name: '陳', course: 'wed', group: W1 }];
    const p = await imp(list);
    expect([p.ok, p.warnings]).toEqual([true, ['「陳」是業師，匯入後會變成學生，不能再評分，也要重新設定密碼']]);
    await call('lab_judge_save', { token: t, course: 'wed', grp: W1, item: 'visual', value: 80 });
    for (const apply of [false, true]) {
      const bad = await imp(list, apply);
      expect(bad).toMatchObject({ ok: false, applied: false });
      expect(bad.errors).toEqual(['「陳」是業師，已經評過分，不能放進學生名單。剛好同名的話，請把學生的名字寫得不一樣']);
    }
    expect((await call<AdminScoring>('lab_admin_scoring', { pw: PW })).judges).toHaveLength(1);
  });
});

describe('各組資料', () => {
  it('網址只收 https；javascript:、http、夾引號都擋下，整批不寫入；業師看得到', async () => {
    const saveItems = (items: unknown, grp = W1) => call<AdminMaterials & Err>('lab_admin_material_save', { pw: PW, course: 'wed', grp, items });
    const ok = await saveItems([
      { kind: 'deck', title: ' 簡報 ', url: ' https://example.com/deck?a=1#p2 ', body: '' },
      { kind: 'feedback', title: '期中', url: '', body: '第一行\n第二行' },
      { kind: 'home', title: '作業二', url: 'https://example.com/2' },
      { kind: 'home', title: '作業一', url: 'https://example.com/1' },
    ]);
    const mine = ok.wed.find((g) => g.group === W1)!.items;
    expect(mine.map((m) => [m.kind, m.title, m.url, m.body])).toEqual([
      ['deck', '簡報', 'https://example.com/deck?a=1#p2', ''],
      ['feedback', '期中', '', '第一行\n第二行'],
      ['home', '作業二', 'https://example.com/2', ''],
      ['home', '作業一', 'https://example.com/1', ''],
    ]);
    for (const url of ['javascript:alert(1)', ' JavaScript:alert(1)', 'http://example.com', 'data:text/html,x', '//example.com', 'https://a.com/"onclick="x', 'https://a.com/ x', 'https://', `https://a.com/${'x'.repeat(1000)}`]) {
      const r = await saveItems([{ kind: 'deck', title: '好的', url: 'https://example.com' }, { kind: 'work', title: '壞的', url }]);
      expect([url.slice(0, 40), r.error]).toEqual([url.slice(0, 40), 'bad_url']);
      expect(r.message).toContain('第 2 筆');
    }
    expect((await saveItems([{ kind: 'secret', title: 'x' }])).error).toBe('bad_items');
    expect((await saveItems([{ kind: 'deck', title: ' ', url: 'https://example.com' }])).error).toBe('bad_items');
    expect((await saveItems(Array.from({ length: 41 }, () => ({ kind: 'work', title: 'x' })))).error).toBe('bad_items');
    expect((await saveItems('x')).error).toBe('bad_items');
    expect((await saveItems([], '第9組')).error).toBe('unknown_group');
    const g = await call<JudgeGroup>('lab_judge_group', { token: await mentorToken(), course: 'wed', grp: W1 });
    expect(g.materials).toEqual(mine);
    // 清空
    expect((await saveItems([])).wed.find((x) => x.group === W1)!.items).toEqual([]);
  });
});

describe('其他成績', () => {
  type Saved = { ok: boolean; applied: boolean; rows: number; errors: string[] } & Err;
  const saveGrades = (entries: unknown, apply = true, course = 'wed') => call<Saved>('lab_admin_grades_save', { pw: PW, course, entries, apply });
  const extra = async () => (await call<ExportData>('lab_admin_export', { pw: PW })).extra.wed;

  it('預覽不寫入；有一筆錯就整批不寫入；同一個人重複以最後一筆為準；空白就是空白，不是 0', async () => {
    const good = [{ name: ' 甲 ', attendance: 95.5, homework: null, personal: 0 }, { name: '乙', attendance: 60 }];
    expect(await saveGrades(good, false)).toMatchObject({ ok: true, applied: false, rows: 2, errors: [] });
    expect(await extra()).toEqual({});
    expect(await saveGrades(good)).toMatchObject({ ok: true, applied: true, rows: 2 });
    expect(await extra()).toEqual({
      甲: { attendance: 95.5, homework: null, personal: 0 },
      乙: { attendance: 60, homework: null, personal: null },
    });
    const bad = await saveGrades([{ name: '丙', attendance: 90 }, { name: '路人', attendance: 90 }, { name: '乙', homework: 101 }, { name: '丙', personal: '90' }]);
    expect(bad).toMatchObject({ ok: false, applied: false, rows: 1 });
    expect(bad.errors).toHaveLength(3);
    expect(await extra()).not.toHaveProperty('丙');
    await saveGrades([{ name: '丙', attendance: 10 }, { name: '丙', attendance: 20 }]);
    expect((await extra())['丙'].attendance).toBe(20);
    expect((await saveGrades('x')).error).toBe('bad_items');
    expect((await saveGrades([], true, 'fri')).error).toBe('bad_course');
    // 辛只修週四
    expect((await saveGrades([{ name: '辛', attendance: 90 }])).ok).toBe(false);
  });
});

describe('匯出', () => {
  it('一次拿到評分、互評、原始內容、其他成績，和各頁看到的相同', async () => {
    const t = await mentorToken();
    for (const item of ['creative', 'visual', 'experience']) await call('lab_judge_save', { token: t, course: 'wed', grp: W1, item, value: 80 });
    await submit('甲', full());
    await call('lab_admin_grades_save', { pw: PW, course: 'wed', entries: [{ name: '甲', homework: 88 }], apply: true });
    const x = await call<ExportData>('lab_admin_export', { pw: PW });
    expect(Object.keys(x).sort()).toEqual(['at', 'extra', 'peer', 'raw', 'scoring']);
    expect(x.scoring.courses.wed.groups[0]).toMatchObject({ group: W1, angelAvg: 80, semAvg: 80 });
    expect(x.scoring.courses).toEqual((await call<AdminScoring>('lab_admin_scoring', { pw: PW })).courses);
    expect(x.peer.courses).toEqual((await adminPeer()).courses);
    expect(x.raw.wed).toEqual((await call<{ forms: PeerRawForm[] }>('lab_admin_peer_raw', { pw: PW, course: 'wed' })).forms);
    expect(x.raw.thu).toEqual([]);
    expect(x.extra).toEqual({ wed: { 甲: { attendance: null, homework: 88, personal: null } }, thu: {} });
  });
});

describe('當天時間', () => {
  const T = Date.UTC(2027, 0, 14, 5, 5); // 台灣 13:05
  const patch = (p: unknown) => call<EventInfo & Err>('lab_admin_event', { pw: PW, patch: p });

  it('沒改就照上台順序每組 20 分鐘算休息和結束；助教可以改、可以改回預設', async () => {
    let e = await patch({ wedStart: T, thuStart: T + 2 * HOUR });
    expect(e.startAt).toEqual({ wed: T, thu: T + 2 * HOUR });
    // 週三 2 組、週四 2 組，每組 20 分鐘
    expect(e.breakAt).toBe(T + 40 * 60_000);
    expect(e.endAt).toBe(T + 2 * HOUR + 40 * 60_000);
    expect(e.orders).toEqual({ wed: [W1, W2], thu: [T1, T2] });
    e = await patch({ breakAt: T + HOUR, endAt: T + 4 * HOUR });
    expect([e.breakAt, e.endAt, e.startAt.wed]).toEqual([T + HOUR, T + 4 * HOUR, T]);
    expect((await patch({ breakAt: null })).breakAt).toBe(T + 40 * 60_000);
    // 公開狀態跟著變，畫面不用重新整理
    expect((await state()).event).toMatchObject({ endAt: T + 4 * HOUR, test: false });
  });

  it('助教改上台順序：開著頁面的人下一次查詢就看得到', async () => {
    const { version } = await state();
    await call('lab_admin_order', { pw: PW, course: 'thu', groups: [T2, T1] });
    const s = await call<{ unchanged?: boolean; event?: EventInfo }>('lab_state', { since: version });
    expect(s.unchanged).toBeUndefined();
    expect(s.event?.orders.thu).toEqual([T2, T1]);
  });

  it('格式不對、截止早於開放都擋下，原本的時間不變', async () => {
    const before = await patch({});
    for (const p of [{ wedStart: '2027-01-14' }, { foo: 1 }, { peerCloseAt: null }, { peerOpenAt: T, peerCloseAt: T }, { endAt: 9e15 }, [1], 'x']) {
      expect((await patch(p)).error).toBe('bad_event');
    }
    expect(await patch({})).toEqual(before);
    const moved = await patch({ peerOpenAt: T, peerCloseAt: T + HOUR });
    expect([moved.peerOpenAt, moved.peerCloseAt]).toEqual([T, T + HOUR]);
  });

  it('互評期間學生先上來填，不算到場，也不會被倒扣', async () => {
    await submit('甲', full());
    await phase('wed', 'open');
    await invest('丁', W1, 10 * W);
    await phase('wed', 'close');
    const r = await call<{ groups: { group: string; penalty: number }[] }>('lab_admin_results', { pw: PW, course: 'wed' });
    expect(r.groups.find((g) => g.group === W1)?.penalty).toBe(0);
  });
});
