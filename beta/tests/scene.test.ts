// 測試版的四種情境（supabase/test-seed.sql）：都能切換、假資料看起來對；正式版不能用。
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../server/db.ts';
import type { AdminPeer, AdminScoring, JudgeState, PeerState } from '../shared/score.ts';
import type { AdminOverview, HistoryPoint, MeState, PublicState } from '../shared/types.ts';
import { call as callAt, startServer, type Err } from './kit.ts';

const PW = 'admin';
let db: Db;
let server: Server;
let base = '';
beforeAll(async () => {
  db = await openDb({ dataDir: null, adminPassword: PW, scene: 'live' });
  ({ server, base } = await startServer(db));
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await db.close();
});
const call = <T,>(fn: string, args: Record<string, unknown> = {}) => callAt<T>(fn, args, base);
const scene = (s: unknown, pw = PW) => call<AdminOverview & Err>('lab_admin_test_scene', { pw, scene: s });
const scoring = () => call<AdminScoring>('lab_admin_scoring', { pw: PW });
const state = () => call<PublicState>('lab_state');
const login = async (name: string, password: string) => {
  const r = await call<{ token: string; me: MeState } & Err>('lab_login', { name, password });
  expect(r.error).toBeUndefined();
  return r;
};

describe('測試情境', () => {
  it('五種都能切，切來切去不會壞；登入中的人不會被登出', async () => {
    const student = (await login('王小明', '0101')).token;
    const mentor = (await login('業師A', '1001')).token;
    for (const s of ['peer', 'live', 'dark', 'break', 'award', 'live', 'award', 'peer', 'dark', 'break', 'peer']) {
      const r = await scene(s);
      expect([s, r.error]).toEqual([s, undefined]);
      expect(r.roster).toHaveLength(48);
      const pub = await state();
      expect(pub.courses.wed.groups).toHaveLength(5);
      expect(pub.courses.thu.groups).toHaveLength(7);
      const phases = { peer: ['pending', 'pending'], live: ['open', 'pending'], dark: ['dark', 'pending'], break: ['closed', 'pending'], award: ['closed', 'closed'] }[s];
      expect([s, pub.courses.wed.phase, pub.courses.thu.phase]).toEqual([s, ...phases!]);
      expect((await call<MeState & Err>('lab_me', { token: student })).error).toBeUndefined();
      expect((await call<JudgeState & Err>('lab_judge', { token: mentor })).error).toBeUndefined();
      // 互評期間還在彩排；活動當天的情境都已經開始正式評分
      const { officialAt, rehearsal } = await scoring();
      expect([s, officialAt === null, rehearsal]).toEqual([s, s === 'peer', 0]);
      // 每種情境都能試互評
      const p = await call<PeerState>('lab_peer', { token: student });
      expect(p.courses.map((c) => [c.course, c.canEdit, c.submitted])).toEqual([['wed', true, null], ['thu', true, null]]);
    }
  });

  it('中場休息：VSAI 封盤了還沒揭曉，跨域 9 分鐘後開始', async () => {
    await scene('break');
    const pub = await state();
    expect([pub.active, pub.courses.wed.phase, pub.courses.wed.revealed, pub.courses.thu.phase]).toEqual(['wed', 'closed', false, 'pending']);
    const left = pub.event.startAt.thu! - Date.now();
    expect(left).toBeGreaterThan(8 * 60_000);
    expect(left).toBeLessThanOrEqual(9 * 60_000 + 1000);
  });

  it('提報現場：第 3 組正在報告、有走勢、業師A 剩兩組；沒有人投超過 100 萬或投自己組', async () => {
    await scene('live');
    const pub = await state();
    const order = (await call<AdminOverview>('lab_admin_overview', { pw: PW })).courses.wed.order;
    expect(pub.courses.wed.presenting?.group).toBe(order[2]);
    expect(pub.courses.wed.groups.some((g) => (g.total ?? 0) > 0)).toBe(true);
    expect((await call<Record<string, HistoryPoint[]>>('lab_history')).wed.length).toBeGreaterThanOrEqual(15);
    const s = await scoring();
    expect(s.judges).toHaveLength(7);
    expect(s.judges.filter((j) => j.courses.wed.home).map((j) => j.name)).toEqual(['業師A', '業師B', '業師C']);
    expect(s.courses.wed.missing.find((m) => m.name === '業師A')?.groups).toEqual(order.slice(1));
    const over = await db.pg.query(`select 1 from lab.alloc group by course, name_key having sum(amount) > 1000000
      union all select 1 from lab.alloc a join lab.roster r on r.course = a.course and r.name_key = a.name_key and r.grp = a.grp`);
    expect(over.rows).toEqual([]);
  });

  it('暗盤：正在倒數、金額隱藏，封盤後能結算', async () => {
    await scene('dark');
    const pub = await state();
    expect(pub.courses.wed.darkEndsAt! - pub.now).toBeGreaterThan(200_000);
    expect(pub.courses.wed.groups.every((g) => g.total === null)).toBe(true);
    const r = await call<AdminOverview & Err>('lab_admin_phase', { pw: PW, course: 'wed', action: 'close' });
    expect(r.error).toBeUndefined();
    expect((await call<{ rocket: string[] }>('lab_admin_results', { pw: PW, course: 'wed' })).rocket.length).toBeGreaterThan(0);
  });

  it('等著頒獎：兩場都封盤、分數都評完；週三兩組同分要業師討論，週四可以直接確認', async () => {
    await scene('award');
    const s = await scoring();
    expect(s.courses.wed).toMatchObject({ canConfirm: true, missing: [], angel: [] });
    expect(s.courses.wed.leaders).toHaveLength(2);
    expect(s.courses.thu.canConfirm).toBe(true);
    expect(s.courses.thu.leaders.length).toBeGreaterThan(0);
    for (const c of ['wed', 'thu'] as const) {
      const r = await call<AdminScoring & Err>('lab_admin_angel_confirm', { pw: PW, course: c, grp: s.courses[c].leaders[0] });
      expect(r.courses[c].angel).toEqual([s.courses[c].leaders[0]]);
    }
    const last = await call<AdminOverview>('lab_admin_stage', { pw: PW, action: 'awards' });
    await call('lab_admin_stage', { pw: PW, action: 'goto', step: last.stage.total - 1 });
    expect((await state()).courses.wed.angel).toEqual([s.courses.wed.leaders[0]]);
    // 確認過之後也能換情境（不會被「已確認」擋住）
    expect((await scene('award')).error).toBeUndefined();
    expect((await scoring()).courses.wed.confirmedAt).toBeNull();
  });

  it('互評情境：有人送出、有人沒送；測試帳號留白', async () => {
    await scene('peer');
    const p = await call<AdminPeer>('lab_admin_peer', { pw: PW });
    for (const c of ['wed', 'thu'] as const) {
      const done = p.courses[c].filter((x) => x.submittedAt !== null).length;
      expect(done).toBeGreaterThan(3);
      expect(done).toBeLessThan(p.courses[c].length);
      for (const x of p.courses[c]) if (x.score !== null) expect(x.score >= 60 && x.score <= 100).toBe(true);
    }
    expect(p.courses.wed.find((x) => x.name === '王小明')?.submittedAt).toBeNull();
  });

  it('情境名稱錯、密碼錯都擋下；test_mode 關掉（正式版）就不能用', async () => {
    expect((await scene('xxx')).error).toBe('bad_scene');
    expect((await scene(null)).error).toBe('bad_scene');
    expect((await scene('live', 'x')).error).toBe('unauthorized');
    await db.pg.exec('update lab.event set test_mode = false where id = 1');
    const before = await state();
    expect((await scene('award')).error).toBe('not_test');
    expect((await state()).version).toBe(before.version);
    expect(before.event.test).toBe(false);
  });
});
