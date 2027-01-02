// 業師評分與天使投資獎：用 PGlite 跑真正的 supabase/score.sql，平均和得獎組都用手算的數字核對。
import { describe, expect, it } from 'vitest';
import type { AdminScoring, JudgeSaved, JudgeState, ScoreItem } from '../shared/score.ts';
import type { AdminOverview, MeState, PublicState, RosterEntry } from '../shared/types.ts';
import { account, call, db, invest, login, me, phase, PW, reset, sleep, state, useInvestServer, W, type Err } from './kit.ts';

useInvestServer();

const W1 = '第1組：牆';
const W2 = '第2組：光';
const W3 = '第3組：雨';
const T1 = '第1組：風';
const T2 = '第2組：心';
const SCORE_ROSTER: RosterEntry[] = [
  { name: '甲', course: 'wed', group: W1 },
  { name: '乙', course: 'wed', group: W1 },
  { name: '丙', course: 'wed', group: W2 },
  { name: '丁', course: 'wed', group: W3 },
  { name: '甲', course: 'thu', group: T1 },
  { name: '庚', course: 'thu', group: T2 },
];

type Flags = { home?: boolean; judging?: boolean; reopened?: boolean };
type JudgeSaveResult = { name: string; password: string | null; scoring: AdminScoring };
const saveJudge = (name: string, courses: { wed?: Flags; thu?: Flags } = {}, more: Record<string, unknown> = {}) =>
  call<JudgeSaveResult & Err>('lab_admin_judge_save', { pw: PW, name, courses, ...more });
const scoring = () => call<AdminScoring>('lab_admin_scoring', { pw: PW });
const wedGroup = async (g: string) => (await scoring()).courses.wed.groups.find((x) => x.group === g)!;
const judgeTokens = new Map<string, string>();
/** 新增業師並登入（密碼＝姓名＋1234） */
async function judge(name: string, courses: { wed?: Flags; thu?: Flags } = {}): Promise<string> {
  expect((await saveJudge(name, courses, { password: `${name}1234` })).error).toBeUndefined();
  const l = await call<{ token: string }>('lab_login', { name, password: `${name}1234` });
  judgeTokens.set(name, l.token);
  return l.token;
}
const save = (name: string, grp: string, item: ScoreItem, value: unknown, course = 'wed', more: { at?: number; round?: number } = {}) =>
  call<JudgeSaved & Err>('lab_judge_save', { token: judgeTokens.get(name), course, grp, item, value, ...more });
async function saveAll(name: string, grp: string, v: [number, number, number], course = 'wed') {
  await save(name, grp, 'creative', v[0], course);
  await save(name, grp, 'visual', v[1], course);
  const r = await save(name, grp, 'experience', v[2], course);
  expect(r.error).toBeUndefined();
  return r;
}
const confirmAngel = (grp: string, course = 'wed') => call<AdminScoring & Err>('lab_admin_angel_confirm', { pw: PW, course, grp });
const stage = (action: string, step?: number) => call<AdminOverview & Err>('lab_admin_stage', { pw: PW, action, step });
const start = () => reset({ roster: SCORE_ROSTER });

describe('權限', () => {
  it('不用登入就能呼叫的只有盤況、走勢、登入、圖片、電視場景、現場模擬圖、現在播的歌、已公布的股神大頭和開盤中的小人物；其他都要憑證或後台密碼', async () => {
    const { rows } = await db.pg.query<{ name: string; args: string[] | null }>(
      `select p.proname as name, p.proargnames as args from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname like 'lab\\_%' order by 1`);
    const open = rows.filter((r) => !r.args?.includes('token') && !r.args?.includes('pw')).map((r) => r.name);
    // lab_tv_page 是中場投到電視的場景：電視不登入，內容已經拿掉姓名（bundleTv）
    // lab_preview_page 是登入頁的模擬圖：有學生和業師的名字，主辦已決定公開；lab_now_playing 只有歌名、歌手和封面
    // lab_god_faces 只給大螢幕上已經公布名字的股神（faces.test.ts）；lab_crowd 只有號碼和大頭，沒有名字（crowd.test.ts）
    expect(open).toEqual(['lab_crowd', 'lab_god_faces', 'lab_group_cover', 'lab_history', 'lab_login', 'lab_now_playing', 'lab_preview_page', 'lab_slide_image', 'lab_state', 'lab_tv_page']);
  });

  it('後台的每一個函式：密碼錯、密碼空白都只拿到錯誤訊息', async () => {
    await start();
    const { rows } = await db.pg.query<{ name: string; args: string[] }>(
      `select p.proname as name, p.proargnames as args from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and 'pw' = any (p.proargnames)`);
    expect(rows.length).toBeGreaterThanOrEqual(30);
    const sample: Record<string, unknown> = {
      course: 'wed', grp: W1, name: '甲', item: 'creative', entries: [], items: [], groups: [], slides: [], courses: {}, patch: {}, faces: {},
      action: 'close', stage: 'demo', step: 1, on_off: true, apply: true, scene: 'live', password: 'abcd', score: 100, reason: 'x', until: 1,
      reset_password: true, slogan: 'x', cover: null, clear_cover: true, page: 'rehearsal', html: '<html>', who: 'x', status: {}, award: 'angel', winners: [W1], keeper: true,
    };
    for (const { name, args } of rows) {
      for (const pw of ['x', '', null]) {
        // 錯 10 次會鎖住（另外測過）：這裡每次都歸零，確定每個函式都真的檢查了密碼
        await db.pg.exec('delete from lab.admin_guard where true');
        const body = Object.fromEntries(args.filter((a) => a in sample).map((a) => [a, sample[a]]));
        const r = await call<Err>(name, { ...body, pw });
        expect([name, Object.keys(r).sort(), r.error]).toEqual([name, ['error', 'message'], 'unauthorized']);
      }
    }
    expect((await state()).courses.wed.phase).toBe('pending');
  });

  it('學生、來賓、沒登入、亂猜的憑證都不能看或改業師評分；業師不能看學生的互評頁', async () => {
    await start();
    await judge('陳');
    const student = (await login('甲')).token;
    const guest = await account('路過');
    const cases: [unknown, string][] = [
      [student, 'forbidden'], [guest, 'forbidden'], ['', 'bad_session'], [null, 'bad_session'], ['f'.repeat(64), 'bad_session'], ['陳', 'bad_session'],
    ];
    for (const [token, error] of cases) {
      for (const r of [
        await call<Err>('lab_judge', { token }),
        await call<Err>('lab_judge_group', { token, course: 'wed', grp: W1 }),
        await call<Err>('lab_judge_save', { token, course: 'wed', grp: W1, item: 'creative', value: 100 }),
      ]) {
        expect(Object.keys(r).sort()).toEqual(['error', 'message']);
        expect(r.error).toBe(error);
      }
    }
    expect((await db.pg.query('select 1 from lab.score')).rows).toEqual([]);
    expect((await call<Err>('lab_peer', { token: judgeTokens.get('陳') })).error).toBe('forbidden');
    expect((await call<Err>('lab_peer', { token: guest })).error).toBe('forbidden');
  });

  it('業師只看得到自己的分數，存的時候也只會改到自己的', async () => {
    await start();
    await judge('陳', { wed: { home: true } });
    await judge('林');
    await saveAll('陳', W1, [91, 82, 73]);
    await save('林', W1, 'creative', 44);
    const a = await call<JudgeState>('lab_judge', { token: judgeTokens.get('陳') });
    expect(a.name).toBe('陳');
    expect(a.courses.wed).toMatchObject({ course: 'wed', home: true, judging: true, reopened: false, canEdit: true, order: [W1, W2, W3] });
    expect(a.courses.thu).toMatchObject({ home: false, judging: true, scores: {} });
    expect(Object.keys(a.courses.wed.scores)).toEqual([W1]);
    expect(a.courses.wed.scores[W1]).toMatchObject({ creative: 91, visual: 82, experience: 73, total: 81.1 });
    const b = await call<JudgeState>('lab_judge', { token: judgeTokens.get('林') });
    expect(b.courses.wed.scores[W1]).toMatchObject({ creative: 44, visual: null, experience: null, total: null });
    // 只看名字和分數：伺服器時間的毫秒數可能剛好有這幾個數字
    expect(JSON.stringify(b)).not.toContain('陳');
    expect(JSON.stringify(b.courses).replace(/\d{10,}/g, '')).not.toMatch(/91|82|73/);
  });
});

describe('存分數', () => {
  it('0 和 100 可以、null 是清掉；101、負數、小數、文字都擋下；項目、場次、組別錯也擋下', async () => {
    await start();
    await judge('陳');
    for (const v of [0, 100, 60, null]) {
      const r = await save('陳', W1, 'visual', v);
      expect(r).toMatchObject({ course: 'wed', group: W1, score: { creative: null, visual: v, experience: null, total: null } });
    }
    for (const v of [101, -1, 85.5, 0.1, 'NaN', 'Infinity', 1e9]) expect((await save('陳', W1, 'visual', v)).error).toBe('bad_value');
    expect((await save('陳', '第9組', 'visual', 80)).error).toBe('unknown_group');
    // 週四的組名不能存到週三
    expect((await save('陳', T1, 'visual', 80)).error).toBe('unknown_group');
    expect((await save('陳', W1, 'visual', 80, 'fri')).error).toBe('bad_course');
    expect((await save('陳', W1, 'total' as ScoreItem, 80)).error).toBe('bad_item');
    expect((await db.pg.query('select course, grp from lab.score')).rows).toEqual([{ course: 'wed', grp: W1 }]);
  });

  it('三項評完才有總分（創意 30%、視覺 30%、體驗設計 40%），沒評不會當成 0 分；每次改分都留紀錄', async () => {
    await start();
    await judge('陳');
    expect((await save('陳', W1, 'creative', 95)).score.total).toBeNull();
    expect((await save('陳', W1, 'visual', 0)).score.total).toBeNull();
    // 95×0.3 + 0×0.3 + 87×0.4 = 28.5 + 34.8
    expect((await save('陳', W1, 'experience', 87)).score.total).toBe(63.3);
    await save('陳', W1, 'creative', 96);
    await save('陳', W1, 'creative', 96); // 沒變：不留紀錄
    expect((await save('陳', W1, 'visual', null)).score.total).toBeNull();
    const log = await db.pg.query('select item, old_value, new_value from lab.score_log order by id');
    expect(log.rows.map((r) => Object.values(r as object))).toEqual([
      ['creative', null, 95], ['visual', null, 0], ['experience', null, 87], ['creative', 95, 96], ['visual', 0, null],
    ]);
  });

  it('沒有參與這一場評審的業師不能存；取消勾選前打的分數留著，但不採計', async () => {
    await start();
    await judge('陳', { wed: { judging: true }, thu: { judging: false } });
    expect((await save('陳', T1, 'creative', 80, 'thu')).error).toBe('not_judging');
    await saveAll('陳', W1, [80, 80, 80]);
    await saveJudge('陳', { wed: { judging: false } });
    expect((await save('陳', W1, 'creative', 90)).error).toBe('not_judging');
    expect((await call<JudgeState>('lab_judge', { token: judgeTokens.get('陳') })).courses.wed).toMatchObject({ judging: false, canEdit: false });
    const g = await wedGroup(W1);
    expect(g).toMatchObject({ angelAvg: null, angelN: 0 });
    expect(g.cells['陳'].total).toBe(80);
  });

  it('只用帳號頁新增的業師，不用等助教打開評分頁也能馬上評分', async () => {
    await start();
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '新業師', role: 'mentor', password: 'abcd' }], apply: true });
    const { token } = await call<{ token: string }>('lab_login', { name: '新業師', password: 'abcd' });
    judgeTokens.set('新業師', token);
    expect((await save('新業師', W1, 'creative', 80)).error).toBeUndefined();
  });
});

describe('斷線後補送', () => {
  const judgeState = (name: string) => call<JudgeState>('lab_judge', { token: judgeTokens.get(name) });
  const logs = async () => (await db.pg.query<{ v: number | null }>('select new_value as v from lab.score_log order by id')).rows.map((r) => r.v);

  it('以最後按下的那一次為準：比較早按、晚到的不存，回傳現在的分數和 stale', async () => {
    await start();
    await judge('陳');
    const t = Date.now() - 60_000;
    // 筆電後來改成 75，斷線的手機才把更早按的 95 送出來
    expect((await save('陳', W1, 'creative', 75, 'wed', { at: t + 5000 })).stale).toBeUndefined();
    const late = await save('陳', W1, 'creative', 95, 'wed', { at: t });
    expect(late).toMatchObject({ course: 'wed', group: W1, stale: true, score: { creative: 75 } });
    expect((await wedGroup(W1)).cells['陳'].creative).toBe(75);
    expect(await logs()).toEqual([75]);
    // 清掉也算一次改動；同一格才比，別的項目、別的組不受影響
    expect((await save('陳', W1, 'creative', null, 'wed', { at: t + 9000 })).stale).toBeUndefined();
    expect(await save('陳', W1, 'creative', 60, 'wed', { at: t + 8000 })).toMatchObject({ stale: true, score: { creative: null } });
    expect((await save('陳', W1, 'visual', 61, 'wed', { at: t })).score).toMatchObject({ creative: null, visual: 61 });
    expect((await save('陳', W2, 'creative', 62, 'wed', { at: t })).score.creative).toBe(62);
    // 同一筆重送（逾時、其實有存到）：不算比較舊，也不會多一筆紀錄
    expect((await save('陳', W2, 'creative', 62, 'wed', { at: t })).stale).toBeUndefined();
    expect(await logs()).toEqual([75, null, 61, 62]);
    // 後來又按了一次一樣的分數：中間那台晚到的還是比較舊
    await save('陳', W2, 'creative', 62, 'wed', { at: t + 3000 });
    expect((await save('陳', W2, 'creative', 99, 'wed', { at: t + 2000 })).stale).toBe(true);
  });

  it('時鐘快的裝置：當成現在，不會讓之後每一次都存不進去；沒給時間就照收到的順序', async () => {
    await start();
    await judge('陳');
    const now = Date.now();
    expect((await save('陳', W1, 'creative', 70, 'wed', { at: now + 3600_000 })).stale).toBeUndefined();
    await sleep(5);
    expect((await save('陳', W1, 'creative', 80, 'wed', { at: now + 3600_000 })).score.creative).toBe(80);
    expect((await save('陳', W1, 'creative', 81)).score.creative).toBe(81);
    await sleep(5);
    expect((await save('陳', W1, 'creative', 82, 'wed', { at: Date.now() + 0.5 })).score.creative).toBe(82);
    // 奇怪的時間當成沒給
    for (const at of [-5, 1e30]) expect((await save('陳', W1, 'creative', 83, 'wed', { at })).stale).toBeUndefined();
    expect((await save('陳', W1, 'creative', 84, 'wed', { at: 1000 })).stale).toBe(true);
  });

  it('彩排時沒送出去的分數，不會混進正式評分', async () => {
    await start();
    await judge('陳');
    expect((await judgeState('陳')).round).toBe(0);
    expect((await save('陳', W1, 'creative', 50, 'wed', { round: 0, at: Date.now() })).error).toBeUndefined();
    const { officialAt } = await call<AdminScoring>('lab_admin_scores_start', { pw: PW });
    const late = await save('陳', W1, 'creative', 50, 'wed', { round: 0, at: Date.now() });
    expect(late).toEqual({ error: 'old_round', message: '這是彩排時的分數，沒有存進正式評分' });
    expect((await wedGroup(W1)).cells).toEqual({});
    const { round } = await judgeState('陳');
    expect(round).toBe(officialAt);
    expect((await save('陳', W1, 'creative', 90, 'wed', { round, at: Date.now() })).score.creative).toBe(90);
  });
});

describe('封盤和分數一起鎖定', () => {
  it('開盤前、開盤中、暗盤都能改；封盤後鎖定；取消封盤就解開', async () => {
    await start();
    await judge('陳');
    for (const action of [null, 'open', 'dark']) {
      if (action) await phase('wed', action);
      expect((await save('陳', W1, 'creative', 70)).error).toBeUndefined();
      expect((await save('陳', W1, 'creative', 80)).error).toBeUndefined();
    }
    await phase('wed', 'close');
    expect((await save('陳', W1, 'creative', 90)).error).toBe('locked');
    const st = await call<JudgeState>('lab_judge', { token: judgeTokens.get('陳') });
    expect(st.courses.wed.canEdit).toBe(false);
    expect(st.courses.wed.scores[W1].creative).toBe(80);
    // 週四還沒封盤，不受影響
    expect(st.courses.thu.canEdit).toBe(true);
    expect((await save('陳', T1, 'creative', 75, 'thu')).error).toBeUndefined();
    await phase('wed', 'reopen');
    expect((await save('陳', W1, 'creative', 90)).error).toBeUndefined();
  });

  it('暗盤時間到就鎖定，即使還沒有人查詢過狀態', async () => {
    await reset({ roster: SCORE_ROSTER, darkMs: 400 });
    await judge('陳');
    await phase('wed', 'open');
    await phase('wed', 'dark');
    expect((await save('陳', W1, 'creative', 80)).error).toBeUndefined();
    await sleep(550);
    expect((await save('陳', W1, 'creative', 90)).error).toBe('locked');
    expect((await wedGroup(W1)).cells['陳'].creative).toBe(80);
    expect((await scoring()).courses.wed.phase).toBe('closed');
  });

  it('封盤後單獨重新開放一位業師補分；下一次封盤時全部重新鎖定', async () => {
    await start();
    await judge('陳');
    await judge('林');
    await phase('wed', 'open');
    await phase('wed', 'close');
    const r = await saveJudge('陳', { wed: { reopened: true } });
    expect(r.password).toBeNull();
    expect(r.scoring.judges.find((j) => j.name === '陳')?.courses.wed.reopened).toBe(true);
    expect((await save('陳', W1, 'creative', 88)).error).toBeUndefined();
    expect((await save('林', W1, 'creative', 88)).error).toBe('locked');
    await saveJudge('陳', { wed: { reopened: false } });
    expect((await save('陳', W1, 'creative', 89)).error).toBe('locked');
    // 重新開放的狀態下取消封盤、再封盤：不會還留著一個能改分的人
    await saveJudge('陳', { wed: { reopened: true } });
    await phase('wed', 'reopen');
    await phase('wed', 'close');
    expect((await save('陳', W1, 'creative', 90)).error).toBe('locked');
  });
});

describe('兩種平均（手算核對）', () => {
  it('天使投資獎算所有參與的業師；學期成績只算屬於這堂課的；沒評完的不算', async () => {
    await start();
    await judge('陳', { wed: { home: true } });
    await judge('林', { wed: { home: true } });
    await judge('張', { thu: { home: true } });
    await judge('黃', { thu: { home: true } });
    // 陳 90、80、70 → 27＋24＋28＝79；林 100、90、80 → 30＋27＋32＝89；張（週四的業師）60、60、60 → 60
    await saveAll('陳', W1, [90, 80, 70]);
    await saveAll('林', W1, [100, 90, 80]);
    await saveAll('張', W1, [60, 60, 60]);
    // 黃只評了兩項：不算，也不會當成 0 分
    await save('黃', W1, 'creative', 10);
    await save('黃', W1, 'visual', 10);
    let g = await wedGroup(W1);
    expect(g).toMatchObject({ angelAvg: 76, angelN: 3, semAvg: 84, semN: 2 });
    expect(Object.keys(g.cells).sort()).toEqual(['張', '林', '陳', '黃'].sort());
    expect(g.cells['黃'].total).toBeNull();

    // 除不盡：週四 (70＋75＋80＋60)/4＝71.25；屬於週四的只有張、黃 (80＋60)/2＝70
    for (const [n, v] of [['陳', 70], ['林', 75], ['張', 80], ['黃', 60]] as const) await saveAll(n, T1, [v, v, v], 'thu');
    const thu = (await scoring()).courses.thu.groups.find((x) => x.group === T1)!;
    expect(thu).toMatchObject({ angelAvg: 71.25, angelN: 4, semAvg: 70, semN: 2 });

    // 張不參與週三評審：天使投資獎少一個人，學期成績不變
    await saveJudge('張', { wed: { judging: false } });
    g = await wedGroup(W1);
    expect(g).toMatchObject({ angelAvg: 84, angelN: 2, semAvg: 84, semN: 2 });
    // 林改成不屬於週三：學期成績只剩陳
    await saveJudge('林', { wed: { home: false } });
    expect(await wedGroup(W1)).toMatchObject({ angelAvg: 84, angelN: 2, semAvg: 79, semN: 1 });
    // 陳也不參與：學期成績沒有人可以算
    await saveJudge('陳', { wed: { judging: false } });
    expect(await wedGroup(W1)).toMatchObject({ angelAvg: 89, angelN: 1, semAvg: null, semN: 0 });
    // 完全沒人評的組是 null，不是 0
    expect(await wedGroup(W2)).toMatchObject({ angelAvg: null, angelN: 0, semAvg: null, semN: 0, cells: {} });
  });

  it('平均不會先四捨五入：三位業師 80、80、81 → 80.333…', async () => {
    await start();
    for (const [n, v] of [['陳', 80], ['林', 80], ['張', 81]] as const) {
      await judge(n);
      await saveAll(n, W1, [v, v, v]);
    }
    expect((await wedGroup(W1)).angelAvg).toBeCloseTo(241 / 3, 9);
  });

  it('還沒評完的名單、每位業師評完幾組、依上台順序排列', async () => {
    await start();
    await judge('陳', { thu: { judging: false } });
    await judge('林', { wed: { judging: false } });
    await call('lab_admin_order', { pw: PW, course: 'wed', groups: [W3, W1, W2] });
    await saveAll('陳', W1, [80, 80, 80]);
    await save('陳', W2, 'visual', 70);
    const s = await scoring();
    expect(s.courses.wed.groups.map((g) => g.group)).toEqual([W3, W1, W2]);
    expect(s.courses.wed.judges).toBe(1);
    expect(s.courses.wed.missing).toEqual([{ name: '陳', groups: [W3, W2], items: 5 }]);
    expect(s.courses.thu.missing).toEqual([{ name: '林', groups: [T1, T2], items: 6 }]);
    expect(s.judges.map((j) => [j.name, j.loggedIn, j.hasPassword, j.courses.wed.done, j.courses.wed.judging])).toEqual([
      ['林', true, true, 0, false], ['陳', true, true, 1, true],
    ]);
  });
});

describe('天使投資獎', () => {
  /** 兩位業師、三組都評完：第 1、2 組同分 85，第 3 組 70 */
  async function scored() {
    await start();
    await judge('陳', { thu: { judging: false } });
    await judge('林', { thu: { judging: false } });
    await saveAll('陳', W1, [90, 80, 85]); // 27＋24＋34＝85
    await saveAll('林', W1, [85, 85, 85]); // 85
    await saveAll('陳', W2, [80, 80, 80]); // 80
    await saveAll('林', W2, [90, 90, 90]); // 90
    await saveAll('陳', W3, [70, 70, 70]);
    await saveAll('林', W3, [70, 70, 70]);
    await phase('wed', 'open');
  }

  it('封盤、全部評完才能確認；只能選最高分的組，同分時選哪一組都可以', async () => {
    await scored();
    expect((await scoring()).courses.wed).toMatchObject({ leaders: [W1, W2], canConfirm: false });
    expect((await confirmAngel(W1)).error).toBe('bad_phase');
    await phase('wed', 'dark');
    expect((await confirmAngel(W1)).error).toBe('bad_phase');
    await phase('wed', 'close');
    expect((await scoring()).courses.wed.canConfirm).toBe(true);
    expect((await confirmAngel(W3)).error).toBe('not_leader');
    expect((await confirmAngel('第9組')).error).toBe('not_leader');
    expect((await confirmAngel(W1, 'fri')).error).toBe('bad_course');
    const ok = await confirmAngel(W2);
    expect(ok.courses.wed.angel).toEqual([W2]);
    expect(ok.courses.wed.confirmedAt).toBeGreaterThan(0);
    // 改選同分的另一組
    expect((await confirmAngel(W1)).courses.wed.angel).toEqual([W1]);
    // 取消確認
    const cancelled = await call<AdminScoring>('lab_admin_angel_cancel', { pw: PW, course: 'wed' });
    expect(cancelled.courses.wed).toMatchObject({ angel: [], confirmedAt: null });
    expect((await call<Err>('lab_admin_angel_cancel', { pw: PW, course: 'fri' })).error).toBe('bad_course');
  });

  it('還有人沒評完不能確認；重新開放補完、或取消勾選參與評審之後就可以', async () => {
    await scored();
    await judge('張', { thu: { judging: false } });
    await saveAll('張', W1, [95, 95, 95]);
    await phase('wed', 'close');
    let r = await confirmAngel(W1);
    expect(r.error).toBe('incomplete');
    expect(r.message).toContain('1 位業師');
    await saveJudge('張', { wed: { reopened: true } });
    await saveAll('張', W2, [70, 70, 70]);
    await saveAll('張', W3, [70, 70, 70]);
    // 第 1 組 (85＋85＋95)/3＝88.33、第 2 組 (80＋90＋70)/3＝80
    r = await confirmAngel(W1);
    expect(r.courses.wed).toMatchObject({ angel: [W1], leaders: [W1] });
    // 補分後改了分數：確認作廢，要重新確認
    await save('張', W1, 'creative', 94);
    expect((await scoring()).courses.wed).toMatchObject({ angel: [], confirmedAt: null });
    // 存同一個分數不算改分
    await confirmAngel(W1);
    await save('張', W1, 'creative', 94);
    expect((await scoring()).courses.wed.angel).toEqual([W1]);
    // 取消勾選參與評審：也作廢
    await saveJudge('張', { wed: { judging: false } });
    expect((await scoring()).courses.wed).toMatchObject({ angel: [], confirmedAt: null, leaders: [W1, W2] });
    // 只改「屬於這堂課」不影響天使投資獎
    await confirmAngel(W2);
    await saveJudge('陳', { wed: { home: true } });
    expect((await scoring()).courses.wed.angel).toEqual([W2]);
  });

  it('確認後擋下還原（重置）；取消封盤會讓確認作廢；手動選獎可以重置', async () => {
    await scored();
    await phase('wed', 'close');
    await confirmAngel(W1);
    const blocked = await call<Err>('lab_admin_reset', { pw: PW, course: 'wed' });
    expect(blocked.error).toBe('angel_confirmed');
    expect((await state()).courses.wed.phase).toBe('closed');
    await phase('wed', 'reopen');
    expect((await scoring()).courses.wed).toMatchObject({ phase: 'open', angel: [], confirmedAt: null });
    expect((await call<Err>('lab_admin_reset', { pw: PW, course: 'wed' })).error).toBeUndefined();
    // 手動選（備用）：不算「從分數確認」
    await call('lab_admin_angel', { pw: PW, course: 'wed', groups: [W3] });
    expect((await scoring()).courses.wed).toMatchObject({ angel: [W3], confirmedAt: null });
    expect((await call<Err>('lab_admin_reset', { pw: PW, course: 'wed' })).error).toBeUndefined();
  });

  it('封盤之後才新增的業師不參與那一場，已經確認的得獎組不受影響；真的勾選他才作廢', async () => {
    await scored();
    await phase('wed', 'close');
    await confirmAngel(W1);
    const flags = { judging: true, home: true };
    const r = await saveJudge('王老師', { wed: flags, thu: flags });
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '李老師', role: 'mentor' }], apply: true });
    let s = await scoring();
    for (const name of ['王老師', '李老師']) {
      expect([name, s.judges.find((j) => j.name === name)?.courses.wed.judging, s.judges.find((j) => j.name === name)?.courses.thu.judging]).toEqual([name, false, true]);
    }
    expect(r.scoring.judges.find((j) => j.name === '王老師')?.courses.wed.home).toBe(true);
    expect(s.courses.wed).toMatchObject({ angel: [W1], judges: 2, missing: [] });
    expect(s.courses.wed.confirmedAt).toBeGreaterThan(0);
    s = (await saveJudge('王老師', { wed: { judging: true, reopened: true } })).scoring;
    expect(s.courses.wed).toMatchObject({ angel: [], confirmedAt: null, judges: 3, canConfirm: false });
  });

  it('頒獎走到天使投資獎那一步才公開；公開後改分數會收回', async () => {
    await scored();
    await phase('wed', 'close');
    await confirmAngel(W2);
    const labels = (await stage('awards')).stage.awardLabels;
    const i = labels.indexOf('VSAI（週三）：TNDA 天使投資獎');
    // 前一步是業師拆信封：大螢幕只有封好的信封，還沒公開
    await stage('goto', i - 1);
    expect((await state()).stage.scene).toEqual({ kind: 'envelope', course: 'wed', award: 'angel', label: labels[i - 1] });
    expect((await state()).courses.wed.angel).toBeNull();
    await stage('next');
    let s = await state();
    expect(s.courses.wed.angel).toEqual([W2]);
    expect((s.stage.scene as { groups: { group: string }[] }).groups.map((g) => g.group)).toEqual([W2]);
    await saveJudge('陳', { wed: { reopened: true } });
    await save('陳', W2, 'creative', 0);
    s = await state();
    expect(s.courses.wed.angel).toBeNull();
    expect((s.stage.scene as { groups: unknown[] }).groups).toEqual([]);
  });

  it('頒獎前，公開狀態、走勢、每個人自己的資料裡都找不到分數、業師、候選組、互評', async () => {
    await scored();
    const student = (await login('甲')).token!;
    const guest = await account('路過');
    // 互評：真的送出一份有特殊文字的
    await db.pg.exec(`update lab.event set peer_open_at = now() - interval '1 day', peer_close_at = now() + interval '1 day' where id = 1`);
    const form = { scores: { 甲: [5, 4, 3], 乙: [2, 2, 2] }, notes: { 乙: '秘密印象' }, role: '秘密分工', thanks: '秘密感謝' };
    expect((await call<Err>('lab_peer_submit', { token: student, course: 'wed', form })).error).toBeUndefined();
    await call('lab_admin_peer_adjust', { pw: PW, course: 'wed', name: '乙', score: 77.77, reason: '秘密原因' });
    await call('lab_admin_material_save', { pw: PW, course: 'wed', grp: W1, items: [{ kind: 'feedback', title: '秘密回饋', body: '秘密內容' }] });
    await invest('甲', W2, 10 * W);

    /** 所有不是空值的欄位名稱 */
    const keys = (v: unknown, out = new Set<string>()): Set<string> => {
      if (Array.isArray(v)) for (const x of v) keys(x, out);
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          if (x !== null) out.add(k);
          keys(x, out);
        }
      }
      return out;
    };
    const check = async (when: string) => {
      const views = {
        state: await call<PublicState>('lab_state', {}),
        history: await call('lab_history', {}),
        student: await call('lab_me', { token: student }),
        guest: await call('lab_me', { token: guest }),
        mentor: await call('lab_me', { token: judgeTokens.get('陳') }),
      };
      const text = JSON.stringify({ ...views, mentor: undefined });
      expect(text, when).not.toMatch(/陳|林|秘密|77\.77/);
      const bad = [...keys(views)].filter((k) => /score|creative|visual|experience|judge|leader|angel|confirm|note|thanks|peer(?!OpenAt|CloseAt)|missing/i.test(k));
      expect(bad, when).toEqual([]);
    };
    await check('開盤中');
    await phase('wed', 'dark');
    await check('暗盤');
    await phase('wed', 'close');
    await check('封盤後還沒確認');
    await confirmAngel(W1);
    await check('確認得獎組之後、頒獎前');
    await stage('awards');
    const s = await state();
    expect(s.courses.wed.angel).toBeNull();
    expect(JSON.stringify(s.stage.scene)).not.toContain(W1);
    // 走到「開場」：還是沒有得獎組
    await stage('next');
    await check('頒獎開場');
    // 業師拆信封的時候也沒有
    await stage('next');
    expect((await state()).stage.scene?.kind).toBe('envelope');
    await check('拆天使投資獎的信封');
  });
});

describe('彩排與正式評分', () => {
  it('還原某一場只清投資和盤況：業師分數、互評都留著', async () => {
    await start();
    await judge('陳');
    await saveAll('陳', W1, [80, 80, 80]);
    await phase('wed', 'open');
    await invest('甲', W2, 10 * W);
    await call('lab_admin_reset', { pw: PW, course: 'wed' });
    expect((await me('甲')).courses.wed?.invested).toBe(0);
    expect((await wedGroup(W1)).cells['陳'].total).toBe(80);
  });

  it('開始正式評分：盤開了也能按；清掉彩排分數（留紀錄）、收回重新開放、互評和投資不受影響', async () => {
    await start();
    await db.pg.exec(`update lab.event set peer_open_at = now() - interval '1 day', peer_close_at = now() + interval '1 day' where id = 1`);
    await judge('陳', { wed: { reopened: true } });
    await saveAll('陳', W1, [80, 81, 82]);
    const form = { scores: { 甲: [5, 5, 5], 乙: [4, 4, 4] }, notes: { 乙: '很可靠' }, role: '程式', thanks: '謝謝' };
    await call('lab_peer_submit', { token: (await login('甲')).token, course: 'wed', form });
    await phase('wed', 'open');
    await invest('甲', W2, 10 * W);
    expect(await scoring()).toMatchObject({ officialAt: null, rehearsal: 1 });
    await save('陳', W2, 'creative', 80);
    await save('陳', W3, 'creative', 80);
    await save('陳', W3, 'creative', null); // 按過又清掉：不算
    expect((await scoring()).rehearsal).toBe(2);
    const s = await call<AdminScoring & Err>('lab_admin_scores_start', { pw: PW });
    expect(s.error).toBeUndefined();
    expect(s.rehearsal).toBe(0);
    expect((await me('甲')).courses.wed?.invested).toBe(10 * W);
    expect(s.officialAt).toBeGreaterThan(0);
    expect(s.courses.wed.groups.every((g) => Object.keys(g.cells).length === 0 && g.angelAvg === null)).toBe(true);
    expect(s.judges[0].courses.wed.reopened).toBe(false);
    const wiped = await db.pg.query('select item, old_value, new_value from lab.score_log order by id desc limit 4');
    expect(wiped.rows).toContainEqual({ item: 'experience', old_value: 82, new_value: null });
    const peer = await call<{ courses: { wed: { name: string; score: number | null }[] } }>('lab_admin_peer', { pw: PW });
    expect(peer.courses.wed.find((p) => p.name === '乙')?.score).toBe(90);
    // 正式評分照常；開始之後的分數不算彩排，也不能再清
    expect((await save('陳', W1, 'creative', 99)).error).toBeUndefined();
    expect((await scoring()).rehearsal).toBe(0);
    expect((await call<Err>('lab_admin_scores_start', { pw: PW })).error).toBe('already_started');
    expect((await wedGroup(W1)).cells['陳'].creative).toBe(99);
  });

  it('確認得獎組之後不能清；兩場都還原成未開盤（又彩排了一次）才能再清一次', async () => {
    await start();
    await judge('陳', { thu: { judging: false } });
    for (const g of [W1, W2, W3]) await saveAll('陳', g, [80, 80, 80]);
    await phase('wed', 'open');
    await phase('wed', 'close');
    await confirmAngel(W1);
    expect((await call<Err>('lab_admin_scores_start', { pw: PW })).error).toBe('angel_confirmed');
    await call('lab_admin_angel_cancel', { pw: PW, course: 'wed' });
    const first = await call<AdminScoring & Err>('lab_admin_scores_start', { pw: PW });
    expect(first.error).toBeUndefined();
    await call('lab_admin_reset', { pw: PW, course: 'wed' });
    await save('陳', W1, 'creative', 70);
    const second = await call<AdminScoring & Err>('lab_admin_scores_start', { pw: PW });
    expect(second.officialAt).toBeGreaterThan(first.officialAt!);
    expect(second.courses.wed.groups.every((g) => Object.keys(g.cells).length === 0)).toBe(true);
  });
});

describe('業師名單', () => {
  it('新業師自動產生 4 碼密碼；重設密碼會登出；給的密碼太短、姓名空白、學生都擋下', async () => {
    await start();
    const r = await saveJudge(' 王 老師 ', { wed: { home: true } });
    expect(r.name).toBe('王 老師');
    expect(r.password).toMatch(/^[1-9]\d{3}$/);
    const l = await call<{ token: string }>('lab_login', { name: '王 老師', password: r.password });
    expect(l.token).toBeTruthy();
    // 只改勾選：密碼不動、不登出
    expect((await saveJudge('王 老師', { thu: { judging: false } })).password).toBeNull();
    expect((await call<Err>('lab_judge', { token: l.token })).error).toBeUndefined();
    // 登出之後還是「登入過」；重設密碼才歸零
    const loggedIn = async () => (await scoring()).judges[0].loggedIn;
    const l2 = await call<{ token: string }>('lab_login', { name: '王 老師', password: r.password });
    await call('lab_logout', { token: l2.token });
    expect(await loggedIn()).toBe(true);
    const again = await saveJudge('王 老師', {}, { reset_password: true });
    expect(await loggedIn()).toBe(false);
    expect(again.password).toMatch(/^[1-9]\d{3}$/);
    expect(again.password).not.toBe(r.password);
    expect((await call<Err>('lab_judge', { token: l.token })).error).toBe('bad_session');
    // 沒動到的勾選維持原樣
    expect(again.scoring.judges[0].courses).toMatchObject({ wed: { home: true, judging: true }, thu: { home: false, judging: false } });
    expect((await saveJudge('李', {}, { password: 'abc' })).error).toBe('bad_password');
    expect((await saveJudge('  ')).error).toBe('bad_name');
    expect((await saveJudge('甲')).error).toBe('is_student');
    expect((await call<Err>('lab_admin_judge_save', { pw: PW, name: '李', courses: [] })).error).toBe('bad_courses');
  });

  it('來賓、老師、助理加成業師：原本的登入失效，拿不到評分權', async () => {
    await start();
    const g = { token: await account('王老師', 'teacher') };
    const r = await saveJudge('王老師');
    expect(r.password).toBeTruthy();
    expect((await call<Err>('lab_judge', { token: g.token })).error).toBe('bad_session');
    expect((await call<Err>('lab_login', { name: '王老師', password: '7777' })).error).toBe('bad_password');
  });

  it('評過分的業師不能刪、不能改成來賓；只按過又清掉的可以', async () => {
    await start();
    await judge('陳');
    await save('陳', W1, 'creative', 80);
    const toGuest = () => call<{ ok: boolean; errors: string[] }>('lab_admin_account_save', { pw: PW, entries: [{ name: '陳', role: 'guest' }] });
    expect((await call<Err>('lab_admin_account_delete', { pw: PW, name: '陳' })).error).toBe('has_scores');
    expect((await toGuest()).errors[0]).toContain('已經評過分');
    await save('陳', W1, 'creative', null);
    expect((await toGuest()).ok).toBe(true);
    expect((await call<Err>('lab_admin_account_delete', { pw: PW, name: '陳' })).error).toBeUndefined();
    expect((await scoring()).judges).toEqual([]);
    expect((await call<MeState & Err>('lab_me', { token: judgeTokens.get('陳') })).error).toBe('bad_session');
  });
});
