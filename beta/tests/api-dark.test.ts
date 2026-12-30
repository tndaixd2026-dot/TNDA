// 暗盤倒數、自動封盤、取消封盤（要等真正的時間，所以和其他規則分開跑）。
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../server/db.ts';
import { W, STUDENT_PW, PW, ROSTER, startServer, reset, call, state, login, me, reveal, invest, phase, adminResults, history, sleep, useInvestServer } from './kit.ts';

useInvestServer();

describe('暗盤', () => {
  it('暗盤期間各組金額、排名與暗盤後的走勢都不外洩，學生仍看得到自己的投資', async () => {
    await phase('wed', 'open');
    await invest('甲', '第2組', 30 * W);
    await invest('乙', '第1組', 40 * W);
    await phase('wed', 'dark');
    const histAtDark = (await history()).wed;

    const during = await invest('甲', '第3組', 50 * W);
    expect(during.courses.wed?.alloc).toEqual({ 第2組: 30 * W, 第3組: 50 * W });
    await invest('乙', '第3組', 50 * W);

    const s = await state();
    expect(s.courses.wed.phase).toBe('dark');
    expect(s.courses.wed.groups.every((g) => g.total === null && g.rank === null)).toBe(true);
    expect(s.courses.wed.results).toBeNull();
    expect((await history()).wed).toEqual(histAtDark);
    // 自己的資料只有自己的投資
    const m = await me('乙');
    expect(m.courses.wed).toMatchObject({ alloc: { 第1組: 40 * W, 第3組: 50 * W }, remaining: 10 * W });
    expect(JSON.stringify(m)).not.toContain('第2組": 30');

    await phase('wed', 'close');
    // 封盤後、頒獎揭曉前：金額、名次、暗盤後的走勢與封盤點都還不公開
    const closed = await state();
    expect(closed.courses.wed.groups.every((g) => g.total === null && g.rank === null)).toBe(true);
    expect(closed.courses.wed.results).toBeNull();
    expect((await history()).wed).toEqual(histAtDark);
    expect((await me('乙')).courses.wed).toMatchObject({ result: null, deducted: null, awaiting: true });
    await reveal('wed');
    const shown = await state();
    expect(shown.courses.wed.groups.every((g) => g.total !== null && g.rank !== null)).toBe(true);
    expect((await history()).wed.length).toBeGreaterThan(histAtDark.length);
  });

  it('進入暗盤開始倒數，倒數結束自動封盤並結算（不需要任何人操作）', async () => {
    await reset({ darkMs: 500 });
    await phase('wed', 'open');
    await invest('甲', '第2組', 50 * W);
    await invest('甲', '第3組', 50 * W);
    await phase('wed', 'dark');
    const dark = await state();
    expect(dark.courses.wed.darkEndsAt! - dark.courses.wed.darkAt!).toBe(500);
    await sleep(700);
    // 大螢幕下一次查詢就會看到已封盤；封盤時間就是倒數結束的時間
    const s = await state();
    expect(s.courses.wed.phase).toBe('closed');
    expect(s.courses.wed.closedAt).toBe(s.courses.wed.darkEndsAt);
    // 封盤後結果先不公開，等頒獎揭曉
    expect(s.courses.wed.results).toBeNull();
    expect(s.courses.wed.groups.every((g) => g.total === null)).toBe(true);
    expect((await adminResults('wed')).rocket.length).toBeGreaterThan(0);
    expect((await invest('甲', '第2組', 0)).error).toBe('closed');
  });

  it('倒數結束後就不能再下單（即使還沒有人查詢狀態）', async () => {
    await reset({ darkMs: 300 });
    await phase('wed', 'open');
    await invest('甲', '第2組', 10 * W);
    await phase('wed', 'dark');
    await sleep(450);
    expect((await invest('甲', '第2組', 20 * W)).error).toBe('closed');
    expect((await adminResults('wed')).groups.find((g) => g.group === '第2組')?.raw).toBe(10 * W);
  });

  it('資料存在磁碟：重啟後還原；重啟期間倒數已結束 → 開起來就是已封盤', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'invest-pg-'));
    try {
      const a = await openDb({ dataDir: dir, adminPassword: PW, darkMs: 600, seed: ROSTER, seedPassword: STUDENT_PW });
      const sa = await startServer(a);
      await phase('wed', 'open', sa.base);
      const t = await login('甲', sa.base);
      await call('lab_invest', { token: t.token, course: 'wed', grp: '第2組', amount: 30 * W }, sa.base);
      await phase('wed', 'dark', sa.base);
      sa.server.closeAllConnections();
      await new Promise((r) => sa.server.close(r));
      await a.close();

      await sleep(800);
      const b = await openDb({ dataDir: dir, adminPassword: PW, seed: ROSTER, seedPassword: STUDENT_PW });
      const sb = await startServer(b);
      const s = await state(sb.base);
      expect(s.courses.wed.phase).toBe('closed');
      expect((await me('甲', sb.base)).courses.wed?.alloc).toEqual({ 第2組: 30 * W });
      sb.server.closeAllConnections();
      await new Promise((r) => sb.server.close(r));
      await b.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('取消封盤', () => {
  it('開盤中誤按封盤 → 回到開盤中，投資保留、可繼續投，再封盤重新結算', async () => {
    await phase('wed', 'open');
    await invest('甲', '第2組', 30 * W);
    await phase('wed', 'close');
    expect((await invest('甲', '第2組', 40 * W)).error).toBe('closed');
    const ov = await phase('wed', 'reopen');
    expect(ov.error).toBeUndefined();
    const s = await state();
    expect(s.courses.wed).toMatchObject({ phase: 'open', results: null, closedAt: null });
    expect((await me('甲')).courses.wed).toMatchObject({ alloc: { 第2組: 30 * W }, result: null, deducted: null });
    expect((await history()).wed.some((p) => p.mark === 'close')).toBe(false);
    await invest('甲', '第2組', 50 * W);
    await phase('wed', 'close');
    expect((await adminResults('wed')).groups.find((g) => g.group === '第2組')?.raw).toBe(50 * W);
  });

  it('暗盤中誤按立即封盤 → 回到暗盤、接續剩餘倒數，金額重新隱藏，時間到照樣自動封盤', async () => {
    await reset({ darkMs: 1500 });
    await phase('wed', 'open');
    await invest('甲', '第2組', 30 * W);
    await phase('wed', 'dark');
    await invest('乙', '第3組', 20 * W);
    await sleep(200);
    const closedOv = await phase('wed', 'close');
    expect(closedOv.courses.wed.reopenTo).toBe('dark');
    expect(closedOv.courses.wed.reopenDarkLeftMs).toBeGreaterThan(1000);
    expect(closedOv.courses.wed.reopenDarkLeftMs).toBeLessThanOrEqual(1300);

    await phase('wed', 'reopen');
    const s = await state();
    expect(s.courses.wed.phase).toBe('dark');
    expect(s.courses.wed.groups.every((g) => g.total === null)).toBe(true);
    const left = s.courses.wed.darkEndsAt! - s.now;
    expect(left).toBeGreaterThan(900);
    expect(left).toBeLessThanOrEqual(1300);
    expect((await history()).wed.every((p) => p.totals['第3組'] === 0)).toBe(true);
    expect((await invest('乙', '第3組', 10 * W)).error).toBeUndefined();
    await sleep(left + 200);
    const closed = await state();
    expect(closed.courses.wed.phase).toBe('closed');
    expect((await adminResults('wed')).groups.find((g) => g.group === '第3組')?.raw).toBe(10 * W);
  });

  it('倒數結束自動封盤後取消 → 回到開盤中；只有已封盤才能取消', async () => {
    await reset({ darkMs: 200 });
    expect((await phase('wed', 'reopen')).error).toBe('bad_phase');
    await phase('wed', 'open');
    expect((await phase('wed', 'reopen')).error).toBe('bad_phase');
    await phase('wed', 'dark');
    await sleep(350);
    expect((await state()).courses.wed.phase).toBe('closed');
    await phase('wed', 'reopen');
    const s = await state();
    expect(s.courses.wed).toMatchObject({ phase: 'open', darkEndsAt: null });
    expect((await phase('wed', 'dark')).error).toBeUndefined();
  });
});
