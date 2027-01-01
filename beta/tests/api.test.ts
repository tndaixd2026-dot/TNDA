// 投資規則：用 PGlite 跑真正的 supabase/schema.sql，透過和 Supabase 相同的 RPC 網址驗證所有規則。
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SCHEMA_SQL } from '../server/db.ts';
import { BUDGET } from '../shared/rules.ts';
import { cardLines } from '../shared/envelope.ts';
import { envelopeState, type AdminOverview, type KeeperView, type MeState, type PublicState } from '../shared/types.ts';
import { W, STUDENT_PW, PW, ROSTER, account, base, db, reset, call, login, state, me, reveal, invest, phase, adminResults, sleep, present, presentAt, lotsByName, type Err, useInvestServer } from './kit.ts';

useInvestServer();

describe('登入與名單', () => {
  it('只認名單上的姓名（去空白、全形半形），回傳兩堂課各自的組別與錢包', async () => {
    const m = await me(' 甲　');
    expect(m.name).toBe('甲');
    expect(m.courses.wed).toMatchObject({ group: '第1組', remaining: 100 * W, alloc: {} });
    expect(m.courses.thu).toMatchObject({ group: '第2組', remaining: 100 * W, alloc: {} });
    expect((await me('路人')).error).toBe('not_in_roster');
  });
});

describe('投資規則（全部在資料庫端驗證）', () => {
  it('不能投自己那組，也不能投其他堂課或不存在的組', async () => {
    await phase('wed', 'open');
    expect((await invest('甲', '第1組', 10 * W)).error).toBe('own_group');
    expect((await invest('甲', '第9組', 10 * W)).error).toBe('unknown_group');
    expect((await invest('丁', '第2組', 10 * W)).error).toBe('not_in_course');
    expect((await invest('路人', '第2組', 10 * W)).error).toBe('not_in_roster');
    expect((await me('甲')).courses.wed?.alloc).toEqual({});
  });

  it('沒有單一組上限：可以 all in 100 萬，超過 100 萬才擋；金額必須是非負整數、最小 1 元', async () => {
    await phase('wed', 'open');
    expect((await invest('甲', '第2組', 60 * W)).error).toBeUndefined();
    expect((await invest('甲', '第2組', BUDGET)).error).toBeUndefined();
    expect((await invest('甲', '第2組', BUDGET + 1)).error).toBe('over_budget');
    expect((await invest('甲', '第2組', -1)).error).toBe('bad_amount');
    expect((await invest('甲', '第2組', 1.5)).error).toBe('bad_amount');
    expect((await invest('甲', '第3組', 1)).error).toBe('over_budget');
    expect((await invest('甲', '第2組', 50 * W)).courses.wed?.alloc).toEqual({ 第2組: 50 * W });
    expect((await invest('甲', '第3組', 1)).courses.wed?.alloc).toEqual({ 第2組: 50 * W, 第3組: 1 });
  });

  it('未開盤不能投；開盤中與暗盤可以；封盤後不能投（撤回也不行）', async () => {
    expect((await invest('甲', '第2組', 10 * W)).error).toBe('not_open');
    await phase('wed', 'open');
    expect((await invest('甲', '第2組', 10 * W)).error).toBeUndefined();
    await phase('wed', 'dark');
    expect((await invest('甲', '第2組', 20 * W)).error).toBeUndefined();
    await phase('wed', 'close');
    expect((await invest('甲', '第2組', 30 * W)).error).toBe('closed');
    expect((await invest('甲', '第2組', 0)).error).toBe('closed');
    expect((await me('甲')).courses.wed?.alloc).toEqual({ 第2組: 20 * W });
  });

  it('追加、撤回、調整後餘額正確', async () => {
    await phase('wed', 'open');
    const wallet = (m: MeState) => {
      const c = m.courses.wed!;
      return [c.alloc, c.invested, c.remaining];
    };
    expect(wallet(await invest('甲', '第2組', 30 * W))).toEqual([{ 第2組: 30 * W }, 30 * W, 70 * W]);
    expect(wallet(await invest('甲', '第2組', 50 * W))).toEqual([{ 第2組: 50 * W }, 50 * W, 50 * W]);
    expect(wallet(await invest('甲', '第3組', 50 * W))).toEqual([{ 第2組: 50 * W, 第3組: 50 * W }, 100 * W, 0]);
    expect(wallet(await invest('甲', '第2組', 20 * W))).toEqual([{ 第2組: 20 * W, 第3組: 50 * W }, 70 * W, 30 * W]);
    expect(wallet(await invest('甲', '第3組', 0))).toEqual([{ 第2組: 20 * W }, 20 * W, 80 * W]);
    const totals = Object.fromEntries((await state()).courses.wed.groups.map((g) => [g.id, g.total]));
    expect(totals).toEqual({ 第1組: 0, 第2組: 20 * W, 第3組: 0 });
  });

  it('餘額不足時擋下（四組的課）', async () => {
    await reset({ roster: [
      { name: '己', course: 'thu', group: 'A' },
      { name: '庚', course: 'thu', group: 'B' },
      { name: '辛', course: 'thu', group: 'C' },
      { name: '壬', course: 'thu', group: 'D' },
    ] });
    await phase('thu', 'open');
    await invest('己', 'B', 50 * W, 'thu');
    await invest('己', 'C', 40 * W, 'thu');
    expect((await invest('己', 'D', 20 * W, 'thu')).error).toBe('over_budget');
    expect((await invest('己', 'D', 10 * W, 'thu')).courses.thu?.remaining).toBe(0);
  });

  it('同時大量下單也不會超過餘額（資料庫逐筆鎖定）', async () => {
    await phase('wed', 'open');
    // 甲同時對兩組各送 10 筆 60 萬：只有其中一組成功、總共不超過 100 萬
    const reqs = Array.from({ length: 20 }, (_, i) => invest('甲', i % 2 ? '第2組' : '第3組', 60 * W));
    await Promise.all(reqs);
    const m = await me('甲');
    expect(m.courses.wed?.invested).toBe(60 * W);
    // 再同時送 10 筆超額的，全部被擋
    const over = await Promise.all(Array.from({ length: 10 }, () => invest('乙', '第1組', BUDGET + 1)));
    expect(over.every((r) => r.error === 'over_budget')).toBe(true);
  });

  it('重疊學生上下半場錢包獨立：各 100 萬，互不相通', async () => {
    await phase('wed', 'open');
    await phase('thu', 'open');
    await invest('甲', '第2組', 50 * W, 'wed');
    await invest('甲', '第3組', 50 * W, 'wed');
    let m = await me('甲');
    expect(m.courses.wed?.remaining).toBe(0);
    expect(m.courses.thu).toMatchObject({ remaining: 100 * W, alloc: {} });
    // 週四甲是第2組：可以投第1、3組，不能投第2組（週三的第2組卻可以投）
    expect((await invest('甲', '第1組', 50 * W, 'thu')).error).toBeUndefined();
    expect((await invest('甲', '第3組', 50 * W, 'thu')).error).toBeUndefined();
    expect((await invest('甲', '第2組', 10 * W, 'thu')).error).toBe('own_group');
    m = await me('甲');
    expect(m.courses.wed).toMatchObject({ group: '第1組', alloc: { 第2組: 50 * W, 第3組: 50 * W }, remaining: 0 });
    expect(m.courses.thu).toMatchObject({ group: '第2組', alloc: { 第1組: 50 * W, 第3組: 50 * W }, remaining: 0 });
    await invest('甲', '第1組', 0, 'thu');
    m = await me('甲');
    expect(m.courses.thu?.remaining).toBe(50 * W);
    expect(m.courses.wed?.remaining).toBe(0);
    // 結算也分開：週三甲投完不倒扣；週四甲剩 50 萬 → 週四第2組倒扣
    await phase('wed', 'close');
    await phase('thu', 'close');
    expect((await adminResults('wed')).groups.find((g) => g.group === '第1組')!.deductions).toEqual([]);
    expect((await adminResults('thu')).groups.find((g) => g.group === '第2組')!.deductions).toEqual([{ name: '甲', unspent: 50 * W }]);
  });
});

describe('封盤結算', () => {
  it('未花完從自己那組倒扣（可為負），倍率與個人報酬正確，公開結果不含學生姓名', async () => {
    await phase('wed', 'open');
    await invest('甲', '第2組', 50 * W);
    await invest('甲', '第3組', 50 * W);
    await invest('乙', '第1組', 50 * W);
    await invest('乙', '第3組', 30 * W); // 乙剩 20 萬 → 第2組倒扣
    await me('丙'); // 丙有登入但沒投 → 第3組倒扣 100 萬
    await phase('wed', 'close');
    await reveal('wed');

    const r = await adminResults('wed');
    expect(r.groups.map((g) => [g.group, g.raw, g.penalty, g.final, g.rank, g.multiplier])).toEqual([
      ['第1組', 50 * W, 0, 50 * W, 1, 3],
      ['第2組', 50 * W, 20 * W, 30 * W, 2, 2],
      ['第3組', 80 * W, 100 * W, -20 * W, 3, 1.5],
    ]);
    expect(r.groups[1].deductions).toEqual([{ name: '乙', unspent: 20 * W }]);
    expect(r.groups[2].deductions).toEqual([{ name: '丙', unspent: 100 * W }]);
    expect(r.rocket).toEqual(['第1組']);
    // 甲 = 50×2 + 50×1.5 = 175 萬；乙 = 50×3 + 30×1.5 = 195 萬；丙沒投資不列入個人排名
    expect(r.investors.map((i) => [i.name, i.payout, i.rank])).toEqual([
      ['乙', 195 * W, 1],
      ['甲', 175 * W, 2],
    ]);
    expect(r.stockGods).toEqual(['乙']);
    expect((await me('甲')).courses.wed).toMatchObject({ result: { payout: 175 * W, rank: 2, of: 2 }, deducted: 0 });
    expect((await me('乙')).courses.wed?.deducted).toBe(20 * W);
    expect((await me('丙')).courses.wed).toMatchObject({ result: null, deducted: 100 * W });

    const s = await state();
    expect(s.courses.wed.results!.groups.map((g) => [g.group, g.penalty, g.final])).toEqual([
      ['第1組', 0, 50 * W],
      ['第2組', 20 * W, 30 * W],
      ['第3組', 100 * W, -20 * W],
    ]);
    expect(s.courses.wed.results!.stockGods).toEqual([{ name: '乙', group: '第2組', payout: 195 * W }]);
    expect(s.courses.wed.results!.investorCount).toBe(2);
    // 排行榜與結果只有各組金額（組員名單是頒獎展示用，另外放在 memberNames）
    const json = JSON.stringify({
      results: s.courses.wed.results,
      groups: s.courses.wed.groups.map(({ memberNames: _m, ...g }) => g),
    });
    expect(json).not.toContain('丙');
    expect(json).not.toContain('甲');
  });

  it('規格範例：兩組並列第 1 都是 ×3，下一組是第 3 名 ×1.5；個人報酬同分並列', async () => {
    await phase('wed', 'open');
    await invest('甲', '第2組', 50 * W);
    await invest('甲', '第3組', 30 * W); // 甲剩 20 → 第1組倒扣 20
    await invest('乙', '第1組', 50 * W);
    await invest('乙', '第3組', 30 * W); // 乙剩 20 → 第2組倒扣 20
    await invest('丙', '第1組', 50 * W);
    await invest('丙', '第2組', 50 * W);
    await phase('wed', 'close');
    const r = await adminResults('wed');
    expect(r.groups.map((g) => [g.group, g.final, g.rank, g.multiplier])).toEqual([
      ['第1組', 80 * W, 1, 3],
      ['第2組', 80 * W, 1, 3],
      ['第3組', 60 * W, 3, 1.5],
    ]);
    expect(r.rocket).toEqual(['第1組', '第2組']);
    // 丙 = 300；甲、乙 = 50×3 + 30×1.5 = 195（並列第 2）
    expect(r.investors.map((i) => [i.payout, i.rank])).toEqual([
      [300 * W, 1],
      [195 * W, 2],
      [195 * W, 2],
    ]);
    expect(r.stockGods).toEqual(['丙']);
  });

  it('全部同分時一飛沖天與股神都全部並列；最高的組即使是負數也得獎', async () => {
    await phase('thu', 'open');
    await invest('甲', '第1組', 50 * W, 'thu');
    await invest('甲', '第3組', 50 * W, 'thu');
    await invest('丁', '第2組', 50 * W, 'thu');
    await invest('丁', '第3組', 50 * W, 'thu');
    await invest('戊', '第1組', 50 * W, 'thu');
    await invest('戊', '第2組', 50 * W, 'thu');
    await phase('thu', 'close');
    const r = await adminResults('thu');
    expect(r.groups.every((g) => g.final === 100 * W && g.rank === 1 && g.multiplier === 3)).toBe(true);
    expect(r.rocket).toEqual(['第1組', '第2組', '第3組']);
    expect([...r.stockGods].sort()).toEqual(['丁', '戊', '甲'].sort());

    await reset();
    await phase('wed', 'open');
    await me('甲');
    await me('乙');
    await me('丙');
    await phase('wed', 'close');
    const neg = await adminResults('wed');
    // 三人都登入但沒投 → 三組都是 −100 萬，全部並列第 1 拿一飛沖天；沒人投資 → 股神從缺
    expect(neg.groups.every((g) => g.final === -100 * W && g.rank === 1)).toBe(true);
    expect(neg.rocket).toHaveLength(3);
    expect(neg.investors).toEqual([]);
    expect(neg.stockGods).toEqual([]);
  });

  it('缺席、整場沒登入的同學不倒扣；切換到這一場時頁面開著（查詢自己的資料）就算出席', async () => {
    await phase('thu', 'open');
    await me('丁'); // 還在週三，丁只修週四 → 不算出席週四
    expect((await state()).courses.thu.joined).toBe(0);
    await call('lab_admin_set_active', { pw: PW, course: 'thu' });
    await me('丁'); // 頁面開著，切換場次後回報 → 算出席
    expect((await state()).courses.thu.joined).toBe(1);
    await invest('甲', '第1組', 50 * W, 'thu');
    await invest('甲', '第3組', 50 * W, 'thu');
    await phase('thu', 'close');
    await reveal('thu');
    const r = await adminResults('thu');
    const g = Object.fromEntries(r.groups.map((x) => [x.group, x]));
    expect(g['第1組']).toMatchObject({ raw: 50 * W, penalty: 100 * W, final: -50 * W }); // 丁出席沒投
    expect(g['第3組']).toMatchObject({ raw: 50 * W, penalty: 0, final: 50 * W }); // 戊缺席不扣
    expect(r.investors.map((i) => i.name)).toEqual(['甲']);
    expect((await me('戊')).courses.thu).toMatchObject({ result: null, deducted: 0 });
    // 重置會清掉出席紀錄
    await call('lab_admin_reset', { pw: PW, course: 'thu' });
    expect((await state()).courses.thu.joined).toBe(0);
  });
});

describe('登入身分', () => {
  it('只修其中一堂課的學生，姓名也正確顯示（不會被另一堂課的查詢清空）', async () => {
    expect((await me('乙')).name).toBe('乙');
    expect((await me('丁')).name).toBe('丁');
    expect((await me('甲')).name).toBe('甲');
  });
});

describe('報告時段加權', () => {
  const MIN = 60_000;
  const totals = async () => Object.fromEntries((await state()).courses.wed.groups.map((g) => [g.id, g.total]));

  it('按「開始報告」後投給報告中的組：簡報 ×1.4、演示 ×1.2、講評 ×1.1、之後 ×1；別組 ×1', async () => {
    expect((await present('wed', '第2組')).error).toBeUndefined();
    const pub = (await state()).courses.wed;
    expect(pub.presenting?.group).toBe('第2組');
    expect(pub.presented['第2組']).toBeGreaterThan(0);
    await phase('wed', 'open');
    // 簡報中（剛開始）
    await invest('甲', '第2組', 10 * W);
    expect((await totals())['第2組']).toBe(14 * W);
    // 同時投給沒在報告的第3組 ×1
    await invest('甲', '第3組', 10 * W);
    expect((await totals())['第3組']).toBe(10 * W);
    // 演示（4 分鐘）、講評（12 分鐘）、結束後（17 分鐘）
    await presentAt('第2組', 4 * MIN);
    await invest('甲', '第2組', 20 * W); // +10 萬 ×1.2
    await presentAt('第2組', 12 * MIN);
    await invest('甲', '第2組', 30 * W); // +10 萬 ×1.1
    await presentAt('第2組', 17 * MIN);
    await invest('甲', '第2組', 40 * W); // +10 萬 ×1
    expect((await totals())['第2組']).toBe((14 + 12 + 11 + 10) * W);
    const mine = (await me('甲')).courses.wed!;
    expect(mine.alloc).toEqual({ 第2組: 40 * W, 第3組: 10 * W });
    expect(mine.weighted).toEqual({ 第2組: 47 * W, 第3組: 10 * W });
    expect(mine.invested).toBe(50 * W);
  });

  it('撤回或調低時先扣最晚投的（早投的高加權保留）；撤光再投用新的時段', async () => {
    await phase('wed', 'open');
    await present('wed', '第2組');
    await invest('甲', '第2組', 30 * W); // ×1.4
    await presentAt('第2組', 17 * MIN);
    await invest('甲', '第2組', 50 * W); // +20 萬 ×1
    await invest('甲', '第2組', 20 * W); // 扣 30 萬：先扣 ×1 的 20 萬，再扣 ×1.4 的 10 萬
    expect((await totals())['第2組']).toBe(28 * W);
    await invest('甲', '第2組', 0);
    expect((await totals())['第2組']).toBe(0);
    expect((await lotsByName())['甲']).toBeUndefined();
    await present('wed', '第2組');
    await invest('甲', '第2組', 10 * W);
    expect((await totals())['第2組']).toBe(14 * W);
  });

  it('換下一組上台，上一組的加權時段立即結束；停止計時後全部 ×1', async () => {
    await phase('wed', 'open');
    await present('wed', '第2組');
    await present('wed', '第3組');
    await invest('甲', '第2組', 10 * W);
    await invest('甲', '第3組', 10 * W);
    expect(await totals()).toMatchObject({ 第2組: 10 * W, 第3組: 14 * W });
    const pub = (await state()).courses.wed;
    expect(Object.keys(pub.presented).sort()).toEqual(['第2組', '第3組']);
    await present('wed', null);
    expect((await state()).courses.wed.presenting).toBeNull();
    await invest('甲', '第3組', 20 * W);
    expect((await totals())['第3組']).toBe(24 * W);
  });

  it('加權算進一飛沖天與股神；報酬同分時比下注快慢，快的人拿股神獎', async () => {
    await reset({ roster: [
      { name: '快', course: 'wed', group: 'A' },
      { name: '慢', course: 'wed', group: 'A' },
      { name: '乙', course: 'wed', group: 'B' },
      { name: '丙', course: 'wed', group: 'C' },
    ] });
    await phase('wed', 'open');
    await presentAt('B', 20_000);
    await invest('快', 'B', BUDGET); // all in，簡報 20 秒時 ×1.4
    await presentAt('B', 100_000);
    await invest('慢', 'B', BUDGET); // 簡報 100 秒時，也是 ×1.4
    await presentAt('C', 5 * MIN);
    await invest('乙', 'C', BUDGET); // 演示 ×1.2
    await invest('丙', 'B', BUDGET); // B 沒在報告 ×1
    await phase('wed', 'close');
    const r = await adminResults('wed');
    expect(r.groups.map((g) => [g.group, g.raw, g.rank])).toEqual([['B', 380 * W, 1], ['C', 120 * W, 2], ['A', 0, 3]]);
    const byName = Object.fromEntries(r.investors.map((i) => [i.name, i]));
    expect(byName.快.payout).toBe(420 * W);
    expect(byName.慢.payout).toBe(420 * W);
    expect(byName.快.delayMs).toBeLessThan(byName.慢.delayMs);
    // 押中第 1 名但晚投（丙：100×1×3 = 300 萬）勝過押第 2 名但早投（乙：100×1.2×2 = 240 萬）：眼光優先
    expect(byName.丙.payout).toBe(300 * W);
    expect(byName.乙.payout).toBe(240 * W);
    expect([byName.快.rank, byName.慢.rank, byName.丙.rank, byName.乙.rank]).toEqual([1, 2, 3, 4]);
    expect(r.stockGods).toEqual(['快']);
    expect(byName.丙.delayMs).toBe(16 * MIN);
  });

  it('不分身份都吃時段加權：業師、老師、助理、來賓投的錢也 ×1.4（仍算進總額）', async () => {
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '測試業師', role: 'mentor', password: '8888' }], apply: true });
    const mentor = await call<{ token: string }>('lab_login', { name: '測試業師', password: '8888' });
    await phase('wed', 'open');
    await present('wed', '第2組');
    await call('lab_invest', { token: mentor.token, course: 'wed', grp: '第2組', amount: 50 * W });
    await invest('甲', '第2組', 50 * W);
    expect((await totals())['第2組']).toBe(70 * W + 70 * W);
    const m = await call<MeState>('lab_me', { token: mentor.token });
    expect(m.courses.wed?.weighted).toEqual({ 第2組: 70 * W });
  });

  it('開始報告需要管理員密碼；不存在的組、已封盤都擋下；重置會清除', async () => {
    expect((await call<Err>('lab_admin_present', { pw: 'x', course: 'wed', grp: '第2組' })).error).toBe('unauthorized');
    expect((await present('wed', '第9組')).error).toBe('unknown_group');
    await present('wed', '第2組');
    await phase('wed', 'open');
    await phase('wed', 'close');
    expect((await present('wed', '第3組')).error).toBe('bad_phase');
    expect((await state()).courses.wed.presenting).toBeNull();
    await call('lab_admin_reset', { pw: PW, course: 'wed' });
    const pub = (await state()).courses.wed;
    expect(pub.presenting).toBeNull();
    expect(pub.presented).toEqual({});
  });

  it('跳時段：直接跳到演示／講評（也能跳回簡報），之後下單用新時段加權；已下的單不變', async () => {
    const jump = (stage: string, course = 'wed') => call<AdminOverview & Err>('lab_admin_present_jump', { pw: PW, course, stage });
    const elapsed = async () => {
      const s = await state();
      return s.now - (s.courses.wed.presenting?.startedAt ?? 0);
    };
    expect((await jump('demo')).error).toBe('not_presenting');
    await phase('wed', 'open');
    await present('wed', '第2組');
    await invest('甲', '第2組', 10 * W); // 簡報 ×1.4
    expect((await jump('demo')).error).toBeUndefined();
    expect(await elapsed()).toBeGreaterThanOrEqual(3 * MIN);
    expect(await elapsed()).toBeLessThan(3 * MIN + 5000);
    await invest('甲', '第2組', 20 * W); // +10 萬 ×1.2
    await jump('review');
    expect(await elapsed()).toBeGreaterThanOrEqual(10 * MIN);
    expect(await elapsed()).toBeLessThan(10 * MIN + 5000);
    await invest('甲', '第2組', 30 * W); // +10 萬 ×1.1
    await jump('pitch');
    expect(await elapsed()).toBeLessThan(5000);
    expect((await state()).courses.wed.presenting?.group).toBe('第2組');
    expect((await totals())['第2組']).toBe((14 + 12 + 11) * W);
    // 權限與輸入檢查
    expect((await call<Err>('lab_admin_present_jump', { pw: 'x', course: 'wed', stage: 'demo' })).error).toBe('unauthorized');
    expect((await jump('after')).error).toBe('bad_stage');
    expect((await jump('demo', 'fri')).error).toBe('bad_course');
    await phase('wed', 'close');
    expect((await jump('demo')).error).toBe('bad_phase');
  });
});

describe('管理員', () => {
  it('管理員功能需要密碼（中文、前後空白不影響）', async () => {
    expect(await call('lab_admin_check', { pw: PW })).toEqual({ ok: true });
    expect(await call('lab_admin_check', { pw: ` ${PW}　` })).toEqual({ ok: true });
    expect((await call<Err>('lab_admin_check', { pw: '測試' })).error).toBe('unauthorized');
    expect((await call<Err>('lab_admin_phase', { pw: 'x', course: 'wed', action: 'open' })).error).toBe('unauthorized');
    expect((await call<Err>('lab_admin_overview', { pw: '' })).error).toBe('unauthorized');
    expect((await state()).courses.wed.phase).toBe('pending');
  });

  it('切換場次、匯入名單（預覽→寫入、只取代出現的課堂）、重置', async () => {
    await call('lab_admin_set_active', { pw: PW, course: 'thu' });
    expect((await state()).active).toBe('thu');
    await phase('wed', 'open');
    await invest('甲', '第2組', 30 * W);
    await invest('乙', '第3組', 30 * W);

    const entries = [
      { name: '甲', course: 'wed', group: '第1組' },
      { name: '乙', course: 'wed', group: '第3組' }, // 乙換組 → 投給第3組的錢退回
      { name: '己', course: 'wed', group: '第2組' },
    ];
    const preview = await call<{ ok: boolean; applied: boolean; courses: string[]; dropped: unknown[] }>(
      'lab_admin_roster', { pw: PW, entries, apply: false });
    expect(preview).toMatchObject({ ok: true, applied: false, courses: ['wed'] });
    expect(preview.dropped).toHaveLength(1);
    expect((await me('乙')).courses.wed?.alloc).toEqual({ 第3組: 30 * W }); // 預覽不會改資料

    const applied = await call<{ applied: boolean }>('lab_admin_roster', { pw: PW, entries, apply: true });
    expect(applied.applied).toBe(true);
    expect((await me('乙')).courses.wed?.alloc).toEqual({});
    expect((await me('丙')).error).toBe('not_in_roster');
    expect((await me('丁')).courses.thu?.group).toBe('第1組'); // 週四不受影響

    const bad = await call<{ ok: boolean; errors: string[] }>('lab_admin_roster', {
      pw: PW, entries: [{ name: '甲', course: 'fri', group: '第1組' }, { name: '', course: 'wed', group: 'X' }], apply: true });
    expect(bad.ok).toBe(false);
    expect(bad.errors).toHaveLength(2);

    await call('lab_admin_reset', { pw: PW, course: 'wed' });
    const s = await state();
    expect(s.courses.wed.phase).toBe('pending');
    expect(s.courses.wed.groups.every((g) => g.total === 0)).toBe(true);
  });

  it('已封盤的場次不能改名單；名單少於兩組不能開盤', async () => {
    await phase('wed', 'open');
    await phase('wed', 'close');
    const r = await call<{ ok: boolean; errors: string[] }>('lab_admin_roster', {
      pw: PW, entries: [{ name: '甲', course: 'wed', group: '第1組' }, { name: '乙', course: 'wed', group: '第2組' }], apply: true });
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toContain('已封盤');

    await reset({ roster: [{ name: '甲', course: 'wed', group: '第1組' }] });
    expect((await phase('wed', 'open')).error).toBe('no_groups');
  });

  it('組別依組號排序（阿拉伯數字或中文數字）', async () => {
    await reset({ roster: [
      { name: 'a', course: 'wed', group: '第三組：兩億五千萬Token' },
      { name: 'b', course: 'wed', group: '第一組' },
      { name: 'c', course: 'wed', group: '第10組' },
      { name: 'd', course: 'wed', group: '第二組：組' },
    ] });
    expect((await state()).courses.wed.groups.map((g) => g.id)).toEqual([
      '第一組', '第二組：組', '第三組：兩億五千萬Token', '第10組',
    ]);
  });
});

describe('帳號與密碼', () => {
  it('學生要輸入姓名＋密碼（生日後四碼）；錯 5 次鎖 1 分鐘；憑證失效要重新登入', async () => {
    const ok = await call<{ token?: string; me?: MeState } & Err>('lab_login', { name: ' 甲 ', password: STUDENT_PW });
    expect(ok.token).toMatch(/^[0-9a-f]{64}$/);
    expect(ok.me?.role).toBe('student');
    const bad = await call<Err>('lab_login', { name: '甲', password: '9999' });
    expect(bad.error).toBe('bad_password');
    expect(bad.message).toContain('生日四碼');
    expect((await call<Err>('lab_login', { name: '路人', password: '0101' })).error).toBe('not_in_roster');
    // 沒有憑證不能投資、不能看自己的資料
    expect((await call<Err>('lab_me', { token: 'x'.repeat(64) })).error).toBe('bad_session');
    await phase('wed', 'open');
    expect((await call<Err>('lab_invest', { token: 'x'.repeat(64), course: 'wed', grp: '第2組', amount: 10 * W })).error).toBe('bad_session');
    // 錯 5 次 → 鎖住，連正確密碼也暫時不能登入
    for (let i = 0; i < 4; i++) await call('lab_login', { name: '乙', password: '1111' });
    expect((await call<Err>('lab_login', { name: '乙', password: '1111' })).error).toBe('bad_password');
    expect((await call<Err>('lab_login', { name: '乙', password: STUDENT_PW })).error).toBe('locked');
    // 管理員重設密碼：解鎖，而且舊的登入失效
    const s1 = await call<{ ok: boolean }>('lab_admin_account_save', {
      pw: PW, entries: [{ name: '甲', role: 'student', password: '0926' }], apply: true });
    expect(s1.ok).toBe(true);
    expect((await call<Err>('lab_me', { token: ok.token })).error).toBe('bad_session');
    expect((await call<{ token?: string }>('lab_login', { name: '甲', password: '0926' })).token).toBeTruthy();
    expect((await call<Err>('lab_admin_account_save', { pw: 'x', entries: [], apply: true })).error).toBe('unauthorized');
  });

  it('業師沒給密碼就自動產生 4 碼數字；業師、來賓兩場都能投、每場 100 萬；算進各組總額但不倒扣、不參加股神獎', async () => {
    type Saved = { ok: boolean; created: number; updated: number; passwords: { name: string; password: string }[] };
    const add = await call<Saved>('lab_admin_account_save', { pw: PW, entries: [{ name: '王業師', role: 'mentor' }], apply: true });
    expect(add).toMatchObject({ ok: true, created: 1 });
    expect(add.passwords.map((p) => p.name)).toEqual(['王業師']);
    const pass = add.passwords[0].password;
    expect(pass).toMatch(/^[1-9]\d{3}$/);
    // 再存一次同一位業師：密碼不變、也不再回傳
    expect(await call<Saved>('lab_admin_account_save', { pw: PW, entries: [{ name: '王業師', role: 'mentor' }], apply: true })).toMatchObject({
      ok: true, created: 0, updated: 1, passwords: [] });
    // 學生不能被改成業師
    expect((await call<{ ok: boolean }>('lab_admin_account_save', {
      pw: PW, entries: [{ name: '甲', role: 'mentor' }], apply: false })).ok).toBe(false);
    const mentor = await call<{ token: string; me: MeState }>('lab_login', { name: '王業師', password: ` ${pass} ` });
    expect(mentor.me.role).toBe('mentor');
    expect(Object.keys(mentor.me.courses).sort()).toEqual(['thu', 'wed']);
    expect(mentor.me.courses.wed?.group).toBeNull();
    const guest = { token: await account('巴菲特') };

    await phase('wed', 'open');
    const inv = (t: string, grp: string, amount: number, course = 'wed') =>
      call<MeState & Err>('lab_invest', { token: t, course, grp, amount });
    expect((await inv(mentor.token, '第1組', 50 * W)).error).toBeUndefined();
    expect((await inv(mentor.token, '第1組', BUDGET + 1)).error).toBe('over_budget');
    expect((await inv(guest.token, '第3組', 40 * W)).error).toBeUndefined();
    await invest('甲', '第2組', 50 * W);
    await invest('甲', '第3組', 50 * W);
    expect((await state()).courses.wed.groups.find((g) => g.id === '第1組')?.total).toBe(50 * W);
    // 業師、來賓不算學生人數
    expect((await state()).courses.wed.students).toBe(3);
    await phase('wed', 'close');

    const r = await adminResults('wed');
    const g = Object.fromEntries(r.groups.map((x) => [x.group, x]));
    expect(g['第1組']).toMatchObject({ raw: 50 * W, penalty: 0 });
    expect(g['第3組']).toMatchObject({ raw: 90 * W, penalty: 0 });
    // 股神只比學生
    expect(r.investors.map((i) => i.name)).toEqual(['甲']);
    expect(r.stockGods).toEqual(['甲']);
    expect(r.others?.map((o) => o.name).sort()).toEqual(['巴菲特', '王業師'].sort());
    await reveal('wed');
    // 大螢幕的「N 人投資」：學生 1 人＋業師、來賓 2 人
    expect((await state()).courses.wed.results?.investorCount).toBe(3);
    await call('lab_admin_stage', { pw: PW, action: 'awards' });
    await call('lab_admin_stage', { pw: PW, action: 'goto', step: 1 });
    expect((await state()).stage.scene).toMatchObject({ kind: 'intro', course: 'wed', investors: 3 });
    await call('lab_admin_stage', { pw: PW, action: 'market' });
    const m = await call<MeState>('lab_me', { token: mentor.token });
    expect(m.courses.wed?.result).toMatchObject({ rank: null, of: null });
    expect(m.courses.wed?.result?.payout).toBe(50 * W * g['第1組'].multiplier);
    // 刪除業師帳號：已封盤場次有投資就不能刪
    expect((await call<Err>('lab_admin_account_delete', { pw: PW, name: '王業師' })).error).toBe('closed');
  });
});

describe('登入憑證', () => {
  const loginToken = async (name: string) => (await call<{ token: string }>('lab_login', { name, password: STUDENT_PW })).token;
  const works = async (token: string) => (await call<Err>('lab_me', { token })).error === undefined;

  it('資料庫只存 SHA-256；拿資料庫裡的值不能登入；60 天後失效，再登入一次就清掉過期的', async () => {
    const token = await loginToken('甲');
    const { rows } = await db.pg.query<{ h: string }>('select token_hash as h from lab.session');
    expect(rows).toEqual([{ h: createHash('sha256').update(token).digest('hex') }]);
    expect(await works(token)).toBe(true);
    expect(await works(rows[0].h)).toBe(false);
    await db.pg.exec(`update lab.session set created_at = now() - interval '59 days 23 hours' where true`);
    expect(await works(token)).toBe(true);
    await db.pg.exec(`update lab.session set created_at = now() - interval '60 days 1 minute' where true`);
    expect((await call<Err>('lab_me', { token })).error).toBe('bad_session');
    await loginToken('甲');
    expect((await db.pg.query('select 1 from lab.session')).rows).toHaveLength(1);
  });

  it('登出：這台馬上失效，別台不受影響；亂給憑證也回 ok，不會動到別人', async () => {
    const [a, b, other] = [await loginToken('甲'), await loginToken('甲'), await loginToken('乙')];
    expect(await call('lab_logout', { token: a })).toEqual({ ok: true });
    expect([await works(a), await works(b), await works(other)]).toEqual([false, true, true]);
    for (const token of [a, '', null, 'x'.repeat(64), '%']) expect(await call('lab_logout', { token })).toEqual({ ok: true });
    expect([await works(b), await works(other)]).toEqual([true, true]);
  });

  it('舊版的資料表直接存憑證：重新執行 SQL 檔會換成雜湊，登入中的人不用重新登入', async () => {
    const token = await loginToken('甲');
    await db.pg.exec(`alter table lab.session rename column token_hash to token`);
    await db.pg.query('update lab.session set token = $1 where true', [token]);
    await db.pg.exec(SCHEMA_SQL);
    expect(await works(token)).toBe(true);
    expect((await db.pg.query<{ h: string }>('select token_hash as h from lab.session')).rows[0].h).not.toBe(token);
    await db.pg.exec(SCHEMA_SQL); // 再執行一次：不會重複雜湊
    expect(await works(token)).toBe(true);
  });

  it('密碼不對的提示說得出下一步：學生是生日，其他人是 4 碼數字', async () => {
    const wrong = async (name: string) => (await call<Err>('lab_login', { name, password: 'nope' })).message;
    await account('巴菲特');
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '王業師', role: 'mentor' }], apply: true });
    expect(await wrong('甲')).toBe('密碼不對，請輸入生日四碼，例如 0926');
    for (const name of ['巴菲特', '王業師']) expect(await wrong(name)).toBe('密碼不對，請再輸入一次 4 碼數字');
  });
});

describe('先建成別的身分，後來進了學生名單', () => {
  type Roster = { applied: boolean; warnings: string[]; dropped: { name: string; course: string; reason: string }[] };
  const imp = (apply: boolean) =>
    call<Roster>('lab_admin_roster', { pw: PW, apply, entries: [...ROSTER.filter((r) => r.course === 'wed'), { name: '插班生', course: 'wed', group: '第2組' }] });

  it('先建成來賓、登入過的人：登入和密碼都失效；預覽會提醒，助教看得到還沒有密碼', async () => {
    const g = { token: await account('插班生') };
    await phase('wed', 'open');
    await phase('thu', 'open');
    const inv = (course: string, grp: string) => call<Err>('lab_invest', { token: g.token, course, grp, amount: 10 * W });
    for (const [c, grp] of [['wed', '第1組'], ['wed', '第2組'], ['thu', '第1組']]) expect((await inv(c, grp)).error).toBeUndefined();

    const p = await imp(false);
    expect(p.warnings).toEqual(['「插班生」已經有來賓帳號，匯入後會變成學生，要重新設定密碼']);
    // 投給自己組的、沒有修的那一堂的都退回，而且預覽就看得到
    expect(p.dropped.map((d) => [d.name, d.course])).toEqual([['插班生', 'wed'], ['插班生', 'thu']]);
    expect((await call<MeState>('lab_me', { token: g.token })).role).toBe('guest'); // 預覽不會改資料

    expect((await imp(true)).applied).toBe(true);
    expect((await call<Err>('lab_me', { token: g.token })).error).toBe('bad_session');
    for (const password of ['7777', STUDENT_PW, '']) expect((await call<Err>('lab_login', { name: '插班生', password })).error).toBe('no_password');
    const inserted = async () => (await call<AdminOverview>('lab_admin_overview', { pw: PW })).accounts.find((a) => a.name === '插班生');
    expect(await inserted()).toMatchObject({ role: 'student', hasPassword: false, pin: null });
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '插班生', role: 'student', password: '0926' }], apply: true });
    expect(await inserted()).toMatchObject({ hasPassword: true, pin: null });
    const l = await call<{ me: MeState }>('lab_login', { name: '插班生', password: '0926' });
    expect(l.me.courses.wed?.alloc).toEqual({ 第1組: 10 * W });
    expect((await db.pg.query(`select 1 from lab.alloc where course = 'thu'`)).rows).toEqual([]);
    // 再匯入同一份：已經是學生，密碼不動
    const again = await imp(true);
    expect([again.applied, again.warnings]).toEqual([true, []]);
    expect(await inserted()).toMatchObject({ hasPassword: true, pin: null });
  });
});

describe('來賓變成業師', () => {
  it('來賓改成業師：換新密碼、原本的登入失效', async () => {
    const g = { token: await account('李老師') };
    const r = await call<{ passwords: { name: string; password: string }[] }>('lab_admin_account_save', {
      pw: PW, entries: [{ name: '李老師', role: 'mentor' }], apply: true });
    expect(r.passwords).toHaveLength(1);
    expect((await call<Err>('lab_me', { token: g.token })).error).toBe('bad_session');
    expect((await call<Err>('lab_login', { name: '李老師', password: '7777' })).error).toBe('bad_password');
    expect((await call<{ me: MeState }>('lab_login', { name: '李老師', password: r.passwords[0].password })).me.role).toBe('mentor');
  });

  it('登入連點兩下：兩個請求都登入成功，先拿到的憑證不會失效', async () => {
    await account('急來賓');
    const [a, b] = await Promise.all([1, 2].map(() => call<{ token: string }>('lab_login', { name: '急來賓', password: '7777' })));
    for (const t of [a, b]) expect((await call<MeState>('lab_me', { token: t.token })).name).toBe('急來賓');
  });
});

describe('到場紀錄（決定沒投完會不會倒扣）', () => {
  it('還沒開盤、離第一組上台超過 3 小時：只是先上來填互評，不算到場；3 小時內或開盤後才算', async () => {
    const joined = async () => (await state()).courses.wed.joined;
    await me('甲');
    expect(await joined()).toBe(0);
    await db.pg.exec(`update lab.event set wed_start = now() + interval '3 hours 1 minute' where id = 1`);
    await me('甲');
    expect(await joined()).toBe(0);
    await db.pg.exec(`update lab.event set wed_start = now() + interval '2 hours 59 minutes' where id = 1`);
    await me('甲');
    expect(await joined()).toBe(1);
    // 開盤後不管幾點都算
    await db.pg.exec(`update lab.event set wed_start = now() + interval '10 days' where id = 1`);
    await phase('wed', 'open');
    await me('乙');
    expect(await joined()).toBe(2);
    // 前幾天來填過互評、當天沒來的丙：不倒扣
    await phase('wed', 'close');
    expect((await adminResults('wed')).groups.find((g) => g.group === '第3組')?.penalty).toBe(0);
  });
});

describe('名牌帳號', () => {
  type Saved = { ok: boolean; errors: string[]; created: number; updated: number; passwords: { name: string; password: string }[] };
  const save = (entries: Record<string, unknown>[], apply = true) => call<Saved>('lab_admin_account_save', { pw: PW, entries, apply });
  const accounts = async () => (await call<AdminOverview>('lab_admin_overview', { pw: PW })).accounts;
  const one = async (name: string) => (await accounts()).find((a) => a.name === name);
  const tryLogin = (name: string, password: string) => call<{ token?: string; me?: MeState } & Err>('lab_login', { name, password });

  it('一次建立很多位：每人一組不重複的 4 碼，後台查得到；老師、助理、來賓都只能投資', async () => {
    const names = Array.from({ length: 60 }, (_, i) => `暱稱${i + 1}`);
    const made = await save([{ name: '王教授', role: 'teacher' }, { name: '陳助理', role: 'staff' }, ...names.map((name) => ({ name, role: 'guest' }))]);
    expect(made).toMatchObject({ ok: true, created: 62 });
    const pins = made.passwords.map((p) => p.password);
    expect(new Set(pins).size).toBe(62);
    for (const p of pins) expect(p).toMatch(/^[1-9]\d{3}$/);
    const list = await accounts();
    for (const p of made.passwords) expect(list.find((a) => a.name === p.name)?.pin).toBe(p.password);
    // 學生的生日不存原文
    expect(list.filter((a) => a.role === 'student').every((a) => a.pin === null && a.hasPassword)).toBe(true);

    await phase('wed', 'open');
    for (const [name, role] of [['王教授', 'teacher'], ['陳助理', 'staff'], ['暱稱1', 'guest']]) {
      const l = await tryLogin(name, made.passwords.find((p) => p.name === name)!.password);
      expect(l.me?.role).toBe(role);
      expect(Object.keys(l.me!.courses).sort()).toEqual(['thu', 'wed']);
      const m = await call<MeState & Err>('lab_invest', { token: l.token, course: 'wed', grp: '第1組', amount: 20 * W });
      expect(m.courses.wed?.invested).toBe(20 * W);
      expect((await call<Err>('lab_judge', { token: l.token })).error).toBe('forbidden');
      expect((await call<Err>('lab_peer', { token: l.token })).error).toBe('forbidden');
    }
    expect((await state()).courses.wed.groups.find((g) => g.id === '第1組')?.total).toBe(60 * W);
  });

  it('不能自己註冊、不能換名字：沒有建立過的名字一律查無此人，也不會留下帳號', async () => {
    const before = (await accounts()).length;
    for (const [name, password] of [['巴菲特二號', '7777'], ['路人', 'TNDA'], ['  ', '7777'], ['', '']]) {
      const r = await tryLogin(name, password);
      expect(r.error).toBe('not_in_roster');
      expect(r.message).toContain('學生請打本名，其他人照名牌上的名字');
    }
    expect((await accounts()).length).toBe(before);
    // 名單上的學生被移出名單之後也不能登入
    await call('lab_admin_roster', { pw: PW, apply: true, entries: ROSTER.filter((r) => r.name !== '丙') });
    expect((await tryLogin('丙', STUDENT_PW)).error).toBe('not_in_roster');
  });

  it('密碼可以自己指定；換密碼會登出；同一批重複的名字、學生的名字、錯的身分都擋下，而且一筆都不會存', async () => {
    const token = await account('郭台銘', 'guest', '2317');
    expect((await one('郭台銘'))?.pin).toBe('2317');
    // 同一個名字再登入：同一個帳號，投資還在
    await phase('wed', 'open');
    await call('lab_invest', { token, course: 'wed', grp: '第1組', amount: 20 * W });
    expect((await tryLogin(' 郭台銘 ', '2317')).me?.courses.wed?.invested).toBe(20 * W);
    // 再存一次、沒說要換：密碼不變
    expect(await save([{ name: '郭台銘', role: 'guest' }])).toMatchObject({ ok: true, updated: 1, passwords: [] });
    expect((await call<Err>('lab_me', { token })).error).toBeUndefined();
    const again = await save([{ name: '郭台銘', role: 'guest', reset: true }]);
    expect(again.passwords[0].password).not.toBe('2317');
    expect((await call<Err>('lab_me', { token })).error).toBe('bad_session');
    expect((await tryLogin('郭台銘', '2317')).error).toBe('bad_password');
    expect((await tryLogin('郭台銘', again.passwords[0].password)).me?.courses.wed?.invested).toBe(20 * W);

    const bad = await save([{ name: '新來賓', role: 'guest' }, { name: '新來賓', role: 'guest' }, { name: '甲', role: 'guest' }, { name: '乙', role: '店長' }], false);
    expect(bad.errors).toEqual(['第 2 筆：「新來賓」重複了', '第 3 筆：「甲」是學生，不能改成別的身分', '第 4 筆：身分錯誤']);
    expect(await one('新來賓')).toBeUndefined();
    // 刪掉：登入失效、投資退回
    const t2 = (await tryLogin('郭台銘', again.passwords[0].password)).token;
    await call('lab_admin_account_delete', { pw: PW, name: '郭台銘' });
    expect((await call<Err>('lab_me', { token: t2 })).error).toBe('bad_session');
    expect((await state()).courses.wed.groups.find((g) => g.id === '第1組')?.total).toBe(0);
  });

  it('一直猜密碼會越鎖越久；助教可以解鎖，密碼和已經登入的手機不受影響', async () => {
    const token = await account('巴菲特', 'guest', '4021');
    const seen: string[] = [];
    for (let round = 0; round < 4; round++) {
      for (let i = 0; i < 5; i++) expect((await tryLogin('巴菲特', '0000')).error).toBe('bad_password');
      const locked = await tryLogin('巴菲特', '4021');
      expect(locked.error).toBe('locked');
      seen.push(locked.message!.match(/錯太多次，(.+)後再試/)![1]!);
      await db.pg.exec(`update lab.account set tries = (select jsonb_object_agg(e.key, e.value || jsonb_build_object('until', now() - interval '1 second')) from jsonb_each(tries) e) where name = '巴菲特'`);
    }
    expect(seen).toEqual(['1 分鐘', '30 分鐘', '12 小時', '12 小時']);
    expect(await one('巴菲特')).toMatchObject({ locked: false, fails: 20, loggedIn: true });
    for (let i = 0; i < 5; i++) await tryLogin('巴菲特', '0000');
    expect(await one('巴菲特')).toMatchObject({ locked: true });
    expect(await save([{ name: '巴菲特', role: 'guest', unlock: true }, { name: '甲', role: 'student', unlock: true }])).toMatchObject({ ok: true, updated: 2, passwords: [] });
    expect((await save([{ name: '沒有這個人', role: 'guest', unlock: true }])).ok).toBe(false);
    expect((await call<MeState>('lab_me', { token })).name).toBe('巴菲特');
    expect((await tryLogin('巴菲特', '4021')).token).toBeTruthy();
    expect(await one('巴菲特')).toMatchObject({ locked: false, fails: 0 });
  });

  it('有人拿全班的名字亂猜密碼：只鎖住他自己那邊，同學從別的網路照樣登入；換很多來源猜同一個人，總共 50 次才整個鎖住', async () => {
    const from = async (ip: string, name: string, password: string) =>
      (await (await fetch(`${base}/rest/v1/rpc/lab_login`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ name, password }),
      })).json()) as Err & { token?: string };
    const names = [...new Set(ROSTER.map((r) => r.name))];
    for (const n of names) for (let i = 0; i < 5; i++) expect((await from('6.6.6.6', n, '9999')).error).toBe('bad_password');
    // 他那邊全部鎖住，自己亂填來源也沒有用
    for (const n of names) expect((await from('7.7.7.7, 6.6.6.6', n, STUDENT_PW)).error).toBe('locked');
    // 後台看得到鎖住的人；本人從別的網路登入不受影響，登入成功也不會幫亂猜的人解鎖
    expect((await accounts()).filter((a) => a.role === 'student').every((a) => a.locked)).toBe(true);
    for (const n of names) expect(await from('7.7.7.7', n, STUDENT_PW)).toMatchObject({ token: expect.any(String) });
    expect((await from('6.6.6.6', names[0]!, STUDENT_PW)).error).toBe('locked');
    // 後台一次解鎖全部
    expect(await save(names.map((name) => ({ name, role: 'student', unlock: true })))).toMatchObject({ ok: true, updated: names.length });
    expect((await from('6.6.6.6', names[0]!, STUDENT_PW)).token).toBeTruthy();
    // 換 13 個來源、每個 4 次，都沒碰到「同一個來源 5 次」：第 50 次整個帳號鎖住，從哪裡都要等
    let wrong = 0;
    for (let k = 0; k < 13 && wrong < 50; k++) for (let i = 0; i < 4 && wrong < 50; i++, wrong++) expect((await from(`10.0.0.${k}`, names[1]!, '9999')).error).toBe('bad_password');
    const all = await from('7.7.7.7', names[1]!, STUDENT_PW);
    expect(all).toMatchObject({ error: 'locked' });
    expect(all.message).toContain('12 小時後再試');
    // 重設密碼也會解鎖
    await save([{ name: names[1]!, role: 'student', password: STUDENT_PW }]);
    expect((await from('7.7.7.7', names[1]!, STUDENT_PW)).token).toBeTruthy();
  });

  it('密碼原文只有後台看得到：公開狀態、自己的資料裡都沒有', async () => {
    const token = await account('巴菲特', 'guest', '4021');
    for (const [fn, args] of [['lab_state', {}], ['lab_me', { token }], ['lab_history', {}]] as const) {
      expect(JSON.stringify(await call(fn, args)).replace(/\d{10,}/g, '')).not.toContain('4021');
    }
    expect((await call<Err>('lab_admin_overview', { pw: 'x' })).error).toBe('unauthorized');
  });
});

describe('上台順序', () => {
  it('管理員設定抽籤順序；沒設定的組依組號接在後面；名單換組後自動略過不存在的組', async () => {
    const before = await call<AdminOverview>('lab_admin_overview', { pw: PW });
    expect(before.courses.wed).toMatchObject({ order: ['第1組', '第2組', '第3組'], orderSet: false });
    const ov = await call<AdminOverview & Err>('lab_admin_order', { pw: PW, course: 'wed', groups: ['第3組', '第1組', '第2組'] });
    expect(ov.courses.wed).toMatchObject({ order: ['第3組', '第1組', '第2組'], orderSet: true });
    expect(ov.courses.thu.orderSet).toBe(false);
    // 只排了一部分：其餘依組號接在後面
    const part = await call<AdminOverview>('lab_admin_order', { pw: PW, course: 'wed', groups: ['第2組'] });
    expect(part.courses.wed.order).toEqual(['第2組', '第1組', '第3組']);
    expect((await call<Err>('lab_admin_order', { pw: PW, course: 'wed', groups: ['第9組'] })).error).toBe('unknown_group');
    expect((await call<Err>('lab_admin_order', { pw: PW, course: 'wed', groups: ['第1組', '第1組'] })).error).toBe('duplicate_group');
    expect((await call<Err>('lab_admin_order', { pw: 'x', course: 'wed', groups: [] })).error).toBe('unauthorized');
    // 第3組從名單消失：順序裡自動略過
    await call('lab_admin_order', { pw: PW, course: 'wed', groups: ['第3組', '第2組', '第1組'] });
    await call('lab_admin_roster', { pw: PW, apply: true, entries: ROSTER.filter((r) => r.group !== '第3組' || r.course !== 'wed') });
    const after = await call<AdminOverview>('lab_admin_overview', { pw: PW });
    expect(after.courses.wed.order).toEqual(['第2組', '第1組']);
    // 清除：回到組號順序
    const cleared = await call<AdminOverview>('lab_admin_order', { pw: PW, course: 'wed', groups: [] });
    expect(cleared.courses.wed).toMatchObject({ order: ['第1組', '第2組'], orderSet: false });
  });
});

describe('頒獎與業師總結（大螢幕舞台）', () => {
  const stageAct = (action: string, step?: number) =>
    call<AdminOverview & Err>('lab_admin_stage', { pw: PW, action, step });

  it('TNDA 天使投資獎：管理員選得獎組別；頒獎走到那一步才公開，之前大螢幕與手機都看不到', async () => {
    const angel = (course: string, groups: string[]) => call<AdminOverview & Err>('lab_admin_angel', { pw: PW, course, groups });
    expect((await call<Err>('lab_admin_angel', { pw: 'x', course: 'wed', groups: ['第2組'] })).error).toBe('unauthorized');
    expect((await angel('wed', ['第9組'])).error).toBe('unknown_group');
    await phase('wed', 'open');
    await invest('甲', '第2組', 50 * W);
    await invest('甲', '第3組', 50 * W);
    await phase('wed', 'close');
    const ov = await angel('wed', ['第3組', '第3組']);
    expect(ov.courses.wed.angel).toEqual(['第3組']);
    // 還沒揭曉：公開狀態沒有得獎組別
    expect((await state()).courses.wed.angel).toBeNull();

    const st = await stageAct('awards');
    const labels = st.stage.awardLabels;
    const i = labels.indexOf('VSAI（週三）：TNDA 天使投資獎');
    // 每場只頒第 1 名：開場 → 天使投資獎 → 一飛沖天獎 → 股神獎，每個獎都先拆信封
    expect(labels.slice(i - 2, i + 5)).toEqual([
      'VSAI（週三）：開場',
      'VSAI（週三）：拆信封，TNDA 天使投資獎',
      'VSAI（週三）：TNDA 天使投資獎',
      'VSAI（週三）：拆信封，一飛沖天獎',
      'VSAI（週三）：一飛沖天獎',
      'VSAI（週三）：拆信封，股神獎',
      'VSAI（週三）：股神獎',
    ]);
    // 走到拆信封：天使投資獎還沒公開
    await stageAct('goto', i - 1);
    expect((await state()).courses.wed.angel).toBeNull();
    // 走到天使投資獎：大螢幕顯示得獎組別的作品資訊，公開狀態也有了
    await stageAct('goto', i);
    let s = await state();
    const scene = s.stage.scene as { kind: string; groups: { group: string; memberNames: string[] }[] };
    expect(scene.kind).toBe('angel');
    expect(scene.groups.map((g) => g.group)).toEqual(['第3組']);
    expect(scene.groups[0].memberNames).toEqual(['丙']);
    expect(s.courses.wed.angel).toEqual(['第3組']);
    // 頒獎結束畫面也列出
    await stageAct('goto', 999);
    s = await state();
    expect((s.stage.scene as { courses: { course: string; angel: string[] }[] }).courses[0].angel).toEqual(['第3組']);
    // 退回前一步再改成兩組並列：要重新走到那一步才公開（已經走過那一步時改，會直接公開）
    await stageAct('goto', i - 1);
    await angel('wed', ['第2組', '第3組']);
    expect((await state()).courses.wed.angel).toBeNull();
    await stageAct('next');
    expect((await state()).courses.wed.angel).toEqual(['第2組', '第3組']);
    // 還沒選得獎組別：那一步顯示「業師評分中」（groups 為空）
    await angel('wed', []);
    expect(((await state()).stage.scene as { groups: unknown[] }).groups).toEqual([]);
    // 重置會清除
    await angel('wed', ['第2組']);
    await call('lab_admin_reset', { pw: PW, course: 'wed' });
    expect((await call<AdminOverview>('lab_admin_overview', { pw: PW })).courses.wed.angel).toEqual([]);
  });

  it('兩場封盤後由管理員一步一步揭曉；走到某場第 1 名時該場結果才公開到學生手機', async () => {
    await phase('wed', 'open');
    await invest('甲', '第2組', 50 * W);
    await invest('甲', '第3組', 50 * W);
    await invest('乙', '第1組', 50 * W);
    await invest('乙', '第3組', 50 * W);
    await phase('wed', 'close');
    await call('lab_admin_set_active', { pw: PW, course: 'thu' });
    await phase('thu', 'open');
    await invest('甲', '第1組', 50 * W, 'thu');
    await invest('甲', '第3組', 50 * W, 'thu');
    await phase('thu', 'close');

    expect((await state()).stage.mode).toBe('market');
    expect((await me('甲')).courses.wed).toMatchObject({ result: null, awaiting: true });

    const ov = await stageAct('awards');
    const labels = ov.stage.awardLabels;
    expect(labels[0]).toBe('頒獎典禮開場');
    expect(labels).toContain('VSAI（週三）：一飛沖天獎');
    // 不頒第 2、3 名，也沒有完整排名
    expect(labels.some((l) => /第 [23] 名|完整排名/.test(l))).toBe(false);
    expect(labels).toContain('跨域（週四）：股神獎');
    expect(labels[labels.length - 1]).toBe('頒獎結束');
    // 第 1 名之前（開場、週三天使投資獎）都還沒公開
    const firstWed = labels.indexOf('VSAI（週三）：一飛沖天獎');
    for (let i = 0; i < firstWed - 2; i++) await stageAct('next');
    let s = await state();
    expect(s.stage.mode).toBe('awards');
    expect(s.courses.wed.revealed).toBe(false);
    expect(s.courses.wed.results).toBeNull();
    expect(s.stage.scene?.kind).toBe('angel');
    // 業師拆一飛沖天獎的信封：還沒公開
    await stageAct('next');
    s = await state();
    expect(s.stage.scene).toEqual({ kind: 'envelope', course: 'wed', award: 'rocket', label: 'VSAI（週三）：拆信封，一飛沖天獎' });
    expect(s.courses.wed).toMatchObject({ revealed: false, godRevealed: false, results: null });
    expect((await me('甲')).courses.wed).toMatchObject({ result: null, awaiting: true });

    await stageAct('next');
    s = await state();
    expect(s.stage.scene).toMatchObject({ kind: 'rocket', course: 'wed', rank: 1 });
    // 第 1 名那一步有作品資訊與組員
    expect((s.stage.scene as { groups: { memberNames: string[] }[] }).groups[0].memberNames.length).toBeGreaterThan(0);
    expect(s.courses.wed.revealed).toBe(true);
    expect(s.courses.thu.revealed).toBe(false);
    // 股神獎還沒頒：自己的報酬看得到，股神是誰、自己第幾名都還查不到
    const god = (await call<{ stockGods: string[] }>('lab_admin_results', { pw: PW, course: 'wed' })).stockGods;
    expect(god.length).toBeGreaterThan(0);
    const secret = async () => {
      const p = await state();
      expect(p.courses.wed).toMatchObject({ revealed: true, godRevealed: false });
      expect(p.courses.wed.results?.stockGods).toEqual([]);
      expect(p.courses.wed.results?.investorCount).toBe(2);
      for (const n of ['甲', '乙']) {
        const r = (await me(n)).courses.wed!.result!;
        expect(r.payout).toBeGreaterThan(0);
        expect([r.rank, r.of]).toEqual([null, null]);
      }
    };
    await secret();
    expect((await me('甲')).courses.thu?.result).toBeNull();
    await stageAct('next');
    expect((await state()).stage.scene).toEqual({ kind: 'envelope', course: 'wed', award: 'stockgod', label: 'VSAI（週三）：拆信封，股神獎' });
    await secret();
    // 頒獎頒到一半切回盤況畫面也一樣
    await stageAct('market');
    await secret();
    await stageAct('awards');
    await stageAct('goto', firstWed + 2);
    s = await state();
    expect(s.stage.scene).toMatchObject({ kind: 'stockgod', winners: god.map((name) => ({ name })) });
    expect(s.courses.wed.godRevealed).toBe(true);
    expect(s.courses.wed.results?.stockGods.map((g) => g.name)).toEqual(god);
    expect((await me(god[0])).courses.wed?.result).toMatchObject({ rank: 1, of: 2 });
    expect(s.courses.thu).toMatchObject({ revealed: false, godRevealed: false });

    // 往回走不會收回已公開的結果；跳到最後也會公開週四
    await stageAct('prev');
    expect((await state()).courses.wed.godRevealed).toBe(true);
    await stageAct('goto', 999);
    s = await state();
    expect(s.stage.scene?.kind).toBe('finale');
    expect(s.courses.thu).toMatchObject({ revealed: true, godRevealed: true });

    // 業師總結：預設三頁，數字回顧帶入兩場資料
    const sum = await stageAct('summary');
    expect(sum.stage.slideLabels).toEqual(['業師總結', '數字回顧', '謝謝大家']);
    await stageAct('next');
    s = await state();
    expect(s.stage).toMatchObject({ mode: 'summary', step: 1, total: 3 });
    const recap = (s.stage.scene as { recap: { course: string; invested: number }[] }).recap;
    expect(recap.find((c) => c.course === 'wed')?.invested).toBe(200 * W);
    expect((await stageAct('next', undefined)).stage.step).toBe(2);
    expect((await stageAct('next', undefined)).stage.step).toBe(2); // 已是最後一頁
    // 散場：只有一個畫面，沒有上一頁、下一頁
    expect((await stageAct('end')).stage).toMatchObject({ mode: 'end', step: 0, scene: null });
    expect((await state()).stage).toEqual({ mode: 'end', step: 0, total: 1, scene: null });
    expect((await stageAct('next')).error).toBe('bad_stage');
    expect((await stageAct('market')).stage.mode).toBe('market');
    expect((await call<Err>('lab_admin_stage', { pw: 'x', action: 'awards' })).error).toBe('unauthorized');
  });

  it('取消封盤、重置會收回揭曉；各組封面與 slogan；總結投影片可編輯', async () => {
    await phase('wed', 'open');
    await phase('wed', 'close');
    // 沒頒獎就直接散場：結果一樣會公開
    await stageAct('end');
    expect((await state()).courses.wed).toMatchObject({ revealed: true, godRevealed: true });
    await stageAct('market');
    await phase('wed', 'reopen');
    expect((await state()).courses.wed).toMatchObject({ revealed: false, godRevealed: false });
    expect((await call<AdminOverview>('lab_admin_overview', { pw: PW })).courses.wed).toMatchObject({ revealed: false, godRevealed: false, envelopes: [] });

    const cover = 'data:image/jpeg;base64,' + 'A'.repeat(100);
    const g = await call<AdminOverview & Err>('lab_admin_group', { pw: PW, course: 'wed', grp: '第2組', slogan: ' 讓光說話 ', cover });
    expect(g.groupInfo.wed.find((x) => x.group === '第2組')).toMatchObject({ slogan: '讓光說話', coverVer: 1 });
    const pub = (await state()).courses.wed.groups.find((x) => x.id === '第2組')!;
    expect(pub).toMatchObject({ slogan: '讓光說話', coverVer: 1, memberNames: ['乙'] });
    expect((await call<{ cover: string }>('lab_group_cover', { course: 'wed', grp: '第2組' })).cover).toBe(cover);
    expect((await call<Err>('lab_admin_group', { pw: PW, course: 'wed', grp: '第2組', cover: 'javascript:alert(1)' })).error).toBe('bad_cover');
    expect((await call<Err>('lab_admin_group', { pw: PW, course: 'wed', grp: '第9組', slogan: 'x' })).error).toBe('unknown_group');
    const cleared = await call<AdminOverview>('lab_admin_group', { pw: PW, course: 'wed', grp: '第2組', clear_cover: true });
    expect(cleared.groupInfo.wed.find((x) => x.group === '第2組')?.coverVer).toBeNull();

    const before = (await call<AdminOverview>('lab_admin_overview', { pw: PW })).slides;
    const img = 'data:image/png;base64,' + 'B'.repeat(50);
    const saved = await call<AdminOverview>('lab_admin_slides', {
      pw: PW,
      slides: [
        { id: before[2].id, kind: 'text', title: '謝謝大家', subtitle: '', body: '' },
        { kind: 'text', title: '王小明老師', subtitle: '測試公司', body: '第一點\n第二點', image: img },
      ],
    });
    expect(saved.slides.map((x) => x.title)).toEqual(['謝謝大家', '王小明老師']);
    expect(saved.slides[0].id).toBe(before[2].id);
    expect(saved.slides[1].imageVer).toBe(1);
    expect((await call<{ image: string }>('lab_slide_image', { id: saved.slides[1].id })).image).toBe(img);
    // 沒有給 image 欄位 → 保留原本的圖
    const kept = await call<AdminOverview>('lab_admin_slides', {
      pw: PW, slides: saved.slides.map(({ imageVer: _v, ...x }) => x) });
    expect(kept.slides[1].imageVer).toBe(1);
  });
});

describe('得獎信封', () => {
  const angel = (course: string, groups: string[]) => call<AdminOverview & Err>('lab_admin_angel', { pw: PW, course, groups });
  const pack = (course: string, award: string, winners?: unknown) => call<AdminOverview & Err>('lab_admin_envelope', { pw: PW, course, award, winners });
  const envs = async () => (await call<AdminOverview>('lab_admin_overview', { pw: PW })).courses.wed.envelopes;

  it('封盤後後台馬上看得到三個信封要放誰；放好以後得獎組變了看得出來', async () => {
    await phase('wed', 'open');
    await invest('甲', '第2組', 50 * W);
    expect(await envs()).toEqual([]);
    expect((await pack('wed', 'rocket', ['第2組'])).error).toBe('bad_phase');
    await phase('wed', 'close');
    expect(await envs()).toEqual([
      { award: 'angel', winners: [], packed: null },
      { award: 'rocket', winners: ['第2組'], packed: null },
      { award: 'stockgod', winners: ['甲'], from: ['第1組'], packed: null },
    ]);
    // 寫法和印出來的卡片一樣
    expect((await envs()).flatMap((e) => cardLines('wed', e))).toEqual(['VSAI 第2組', 'VSAI 第1組 甲']);
    expect((await envs()).map(envelopeState)).toEqual(['none', 'todo', 'todo']);
    // 畫面上看到的和現在的不一樣、還沒有得獎組：不收
    expect((await pack('wed', 'rocket', ['第1組'])).error).toBe('winners_changed');
    expect((await pack('wed', 'angel', [])).error).toBe('no_winner');
    expect((await pack('wed', 'best', ['第1組'])).error).toBe('bad_award');
    expect((await pack('mon', 'rocket', ['第2組'])).error).toBe('bad_course');

    await angel('wed', ['第3組', '第1組']);
    expect((await envs())[0].winners).toEqual(['第1組', '第3組']);
    await pack('wed', 'angel', ['第1組', '第3組']);
    await pack('wed', 'rocket', ['第2組']);
    const r = await pack('wed', 'stockgod', ['甲']);
    expect(r.courses.wed.envelopes.map(envelopeState)).toEqual(['done', 'done', 'done']);
    // 公開的資料裡沒有信封
    expect(JSON.stringify(await state())).not.toMatch(/envelope|packed/);

    await angel('wed', ['第3組']);
    expect((await envs())[0]).toEqual({ award: 'angel', winners: ['第3組'], packed: ['第1組', '第3組'] });
    expect((await envs()).map(envelopeState)).toEqual(['changed', 'done', 'done']);
    await angel('wed', []);
    expect(envelopeState((await envs())[0])).toBe('changed');
    expect(envelopeState((await pack('wed', 'angel')).courses.wed.envelopes[0])).toBe('none');

    // 取消封盤再封盤，得獎組換了：信封裡還是舊的卡片，要看得出來
    await phase('wed', 'reopen');
    await invest('甲', '第2組', 0);
    await invest('乙', '第3組', 80 * W);
    await phase('wed', 'close');
    expect((await envs()).map(envelopeState)).toEqual(['none', 'changed', 'changed']);
    await call('lab_admin_reset', { pw: PW, course: 'wed' });
    await phase('wed', 'open');
    await phase('wed', 'close');
    expect((await envs()).every((e) => e.packed === null)).toBe(true);
  });

  it('沒有人投資：沒有股神，不用拆那個信封', async () => {
    await phase('wed', 'open');
    await phase('wed', 'close');
    const { awardLabels } = (await call<AdminOverview>('lab_admin_stage', { pw: PW, action: 'awards' })).stage;
    expect(awardLabels).toContain('VSAI（週三）：股神獎');
    expect(awardLabels).not.toContain('VSAI（週三）：拆信封，股神獎');
  });

  it('負責放卡片的助理：封盤後用自己的帳號看得到要放誰；其他人看不到', async () => {
    const keeper = (name: string, on: boolean) => call<AdminOverview & Err>('lab_admin_keeper', { pw: PW, name, keeper: on });
    const view = (token: string) => call<Extract<KeeperView, { keeper: true }> & Err>('lab_keeper', { token });
    const put = (token: string, winners?: unknown) => call<KeeperView & Err>('lab_keeper_envelope', { token, course: 'wed', award: 'rocket', winners });
    const old = await account('助理甲', 'staff');
    const b = await account('助理乙', 'staff');
    const again = async (name: string) => {
      const { accounts } = await call<AdminOverview>('lab_admin_overview', { pw: PW });
      return (await call<{ token: string }>('lab_login', { name, password: accounts.find((x) => x.name === name)!.pin })).token;
    };
    const teacher = await account('王老師', 'teacher');
    const student = (await login('乙')).token!;
    // 只能開給助理
    for (const name of ['王老師', '乙', '沒有這個人']) expect((await keeper(name, true)).error).toBe('not_found');
    expect((await call<Err>('lab_admin_keeper', { pw: 'wrong', name: '助理甲', keeper: true })).error).toBe('unauthorized');
    const v0 = (await state()).version;
    expect((await keeper('助理甲', true)).accounts.filter((x) => x.keeper).map((x) => x.name)).toEqual(['助理甲']);
    expect((await state()).version).toBeGreaterThan(v0);

    // 名牌背面印著密碼，別人也登得進來：打開以前登入的都失效，之後只有第一支打開的手機看得到
    expect((await view(old)).error).toBe('bad_session');
    const a = await again('助理甲');
    const other = await again('助理甲');

    // 封盤前沒有得獎組
    expect(await view(a)).toEqual({ keeper: true, envelopes: { wed: [], thu: [] } });
    await phase('wed', 'open');
    await invest('甲', '第2組', 50 * W);
    expect(await view(a)).toEqual({ keeper: true, envelopes: { wed: [], thu: [] } });
    expect((await put(a, ['第2組'])).error).toBe('bad_phase');
    await phase('wed', 'close');
    expect((await view(a)) as unknown).toMatchObject({ envelopes: { wed: [{ winners: [] }, { winners: ['第2組'] }, { winners: ['甲'], from: ['第1組'] }], thu: [] } });
    expect(await view(other)).toEqual({ keeper: true, envelopes: null });
    expect((await put(other, ['第2組'])).error).toBe('forbidden');
    // 沒有負責的助理、老師、學生：什麼都拿不到，也不能改
    for (const t of [b, teacher, student]) {
      expect(await view(t)).toEqual({ keeper: false });
      expect((await put(t, ['第2組'])).error).toBe('forbidden');
    }
    expect((await view('x'.repeat(64))).error).toBe('bad_session');
    expect((await put('x'.repeat(64), ['第2組'])).error).toBe('bad_session');
    expect(JSON.stringify(await call('lab_me', { token: a }))).not.toMatch(/keeper|envelope|packed/);

    // 放好了：後台馬上看得到，後台改的助理也看得到
    expect((await put(a, ['第1組'])).error).toBe('winners_changed');
    const v1 = (await state()).version;
    expect((await put(a, ['第2組'])) as unknown).toMatchObject({ envelopes: { wed: [{}, { packed: ['第2組'] }, {}] } });
    expect((await state()).version).toBeGreaterThan(v1);
    expect((await envs()).map(envelopeState)).toEqual(['none', 'done', 'todo']);
    await pack('wed', 'rocket');
    expect((await view(a)) as unknown).toMatchObject({ envelopes: { wed: [{}, { packed: null }, {}] } });

    // 那支手機登出，換下一支打開的
    await call('lab_logout', { token: a });
    expect((await view(other)).envelopes?.wed).toHaveLength(3);
    // 收回、改成別的身分：馬上看不到
    await keeper('助理甲', false);
    expect(await view(other)).toEqual({ keeper: false });
    await keeper('助理乙', true);
    const b2 = await again('助理乙');
    expect((await view(b2)).envelopes?.wed).toHaveLength(3);
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '助理乙', role: 'guest' }], apply: true });
    expect(await view(await again('助理乙'))).toEqual({ keeper: false });
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '助理乙', role: 'staff' }], apply: true });
    expect(await view(await again('助理乙'))).toEqual({ keeper: false });
    // 從業師名單改成業師，再改回助理也一樣
    await keeper('助理乙', true);
    await call('lab_admin_judge_save', { pw: PW, name: '助理乙', courses: {} });
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '助理乙', role: 'staff' }], apply: true });
    expect(await view(await again('助理乙'))).toEqual({ keeper: false });
  });
});

describe('全面檢查（2026-12-08）', () => {
  const stageAct = (action: string, step?: number) =>
    call<AdminOverview & Err>('lab_admin_stage', { pw: PW, action, step });

  it('頒獎中途另一場封盤或取消封盤讓步驟移位時，停在還沒揭曉的那一步不會露出結果', async () => {
    await phase('wed', 'open');
    await invest('乙', '第1組', 50 * W);
    await phase('wed', 'close');
    await call('lab_admin_set_active', { pw: PW, course: 'thu' });
    await phase('thu', 'open');
    await invest('丁', '第2組', 60 * W, 'thu');
    await phase('thu', 'close');
    // 只揭曉週三：走到週三股神獎
    const ov = await stageAct('awards');
    await stageAct('goto', ov.stage.awardLabels.indexOf('VSAI（週三）：股神獎'));
    expect((await state()).courses.wed.revealed).toBe(true);
    expect((await state()).courses.thu.revealed).toBe(false);
    // 已經停在週四的信封時，週三取消封盤：步驟少了一場，大螢幕回到盤況。這時確認週四的天使投資獎，也不會公開週四
    await stageAct('goto', ov.stage.awardLabels.indexOf('跨域（週四）：拆信封，一飛沖天獎'));
    await phase('wed', 'reopen');
    await call('lab_admin_angel', { pw: PW, course: 'thu', groups: ['第2組'] });
    let s = await state();
    expect(s.stage.mode).toBe('market');
    expect([s.courses.thu.revealed, s.courses.thu.angel]).toEqual([false, null]);
    // 週三再封盤：要重新走過信封才公開
    await phase('wed', 'close');
    await call('lab_admin_angel', { pw: PW, course: 'wed', groups: ['第2組'] });
    s = await state();
    expect([s.courses.wed.revealed, s.courses.wed.godRevealed, s.courses.wed.angel]).toEqual([false, false, null]);
    // 走到週四每一步都檢查：還沒揭曉前任何一步都沒有得獎組或股神
    await stageAct('awards');
    const labels = (await stageAct('goto', 0)).stage.awardLabels;
    for (let i = 0; i < labels.length; i++) {
      const raw = JSON.stringify((await call<PublicState>('lab_state', {})).stage.scene);
      if (!(await state()).courses.thu.revealed) expect(raw).not.toContain('丁');
      await stageAct('goto', i + 1);
    }
    expect((await state()).courses.thu.revealed).toBe(true);
  });

  it('頒獎、總結、散場時才封盤：那一場不會沒拆信封就公開', async () => {
    await phase('wed', 'open');
    await phase('thu', 'open');
    await invest('乙', '第1組', 50 * W);
    await invest('丁', '第2組', 60 * W, 'thu');
    await phase('thu', 'close');
    // 週四頒到一半，週三才封盤：週三的步驟插在前面，回到盤況
    const ov = await stageAct('awards');
    await stageAct('goto', ov.stage.awardLabels.indexOf('跨域（週四）：拆信封，股神獎'));
    await phase('wed', 'close');
    expect((await state()).stage.mode).toBe('market');
    // 週三頒到一半，週四才封盤：週四的步驟接在後面，頒獎照舊
    await phase('thu', 'reopen');
    await stageAct('awards');
    await stageAct('goto', 2);
    await phase('thu', 'close');
    let s = await state();
    expect([s.stage.mode, s.stage.step, s.courses.wed.revealed, s.courses.thu.revealed]).toEqual(['awards', 2, false, false]);
    // 散場以後取消封盤再封盤：選天使投資獎不會公開任何東西
    await stageAct('end');
    await phase('wed', 'reopen');
    await phase('wed', 'close');
    await call('lab_admin_angel', { pw: PW, course: 'wed', groups: ['第2組'] });
    s = await state();
    expect([s.stage.mode, s.courses.wed.revealed, s.courses.wed.angel, s.courses.thu.godRevealed]).toEqual(['market', false, null, true]);
  });

  it('業師帳號後來出現在學生名單上 → 改成學生：不能投自己組、沒投完要倒扣', async () => {
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '乙', role: 'mentor' }], apply: true });
    // 乙本來就在名單上：不能改成業師
    expect((await call<{ ok: boolean }>('lab_admin_account_save', { pw: PW, entries: [{ name: '乙', role: 'mentor' }] })).ok).toBe(false);
    // 先建業師、再匯入有他的名單
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '庚', role: 'mentor', password: '8888' }], apply: true });
    const r = await call<{ applied: boolean }>('lab_admin_roster', {
      pw: PW, apply: true, entries: [...ROSTER, { name: '庚', course: 'wed', group: '第2組' }] });
    expect(r.applied).toBe(true);
    // 業師的密碼不能用了，要重新設定成生日四碼
    expect((await call<Err>('lab_login', { name: '庚', password: '8888' })).error).toBe('no_password');
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '庚', role: 'student', password: '0926' }], apply: true });
    const l = await call<{ token: string; me: MeState }>('lab_login', { name: '庚', password: '0926' });
    expect(l.me.role).toBe('student');
    expect(l.me.courses.wed?.group).toBe('第2組');
    await phase('wed', 'open');
    const own = await call<Err>('lab_invest', { token: l.token, course: 'wed', grp: '第2組', amount: 10 * W });
    expect(own.error).toBe('own_group');
  });

  it('重新匯入名單不會清掉業師、來賓的投資', async () => {
    await call('lab_admin_account_save', { pw: PW, entries: [{ name: '測試業師', role: 'mentor', password: '8888' }], apply: true });
    const m = await call<{ token: string }>('lab_login', { name: '測試業師', password: '8888' });
    await phase('wed', 'open');
    await call('lab_invest', { token: m.token, course: 'wed', grp: '第1組', amount: 30 * W });
    const preview = await call<{ dropped: { name: string }[] }>('lab_admin_roster', { pw: PW, entries: ROSTER });
    expect(preview.dropped.map((d) => d.name)).not.toContain('測試業師');
    await call('lab_admin_roster', { pw: PW, entries: ROSTER, apply: true });
    const after = await call<MeState>('lab_me', { token: m.token });
    expect(after.courses.wed?.invested).toBe(30 * W);
  });

  it('名單重新匯入改了英文大小寫，學生仍看得到自己的結果與倒扣', async () => {
    const roster = [
      { name: 'amy', course: 'wed' as const, group: '第1組' },
      { name: '乙', course: 'wed' as const, group: '第2組' },
      { name: '丙', course: 'wed' as const, group: '第3組' },
    ];
    await reset({ roster });
    await phase('wed', 'open');
    await invest('amy', '第2組', 40 * W);
    // 封盤前把名單上的寫法改成 Amy（同一個人）
    await call('lab_admin_roster', { pw: PW, apply: true, entries: roster.map((e) => (e.name === 'amy' ? { ...e, name: 'Amy' } : e)) });
    await phase('wed', 'close');
    await reveal('wed');
    const mine = (await me('amy')).courses.wed;
    expect(mine?.result?.payout).toBeGreaterThan(0);
    expect(mine?.deducted).toBe(60 * W);
  });

  it('管理員密碼連續錯 10 次鎖 1 分鐘（鎖住時正確密碼也不行），之後恢復', async () => {
    for (let i = 0; i < 9; i++) expect((await call<Err>('lab_admin_check', { pw: 'wrong' })).error).toBe('unauthorized');
    // 第 10 次錯：鎖住，並告知要等 1 分鐘
    expect((await call<Err>('lab_admin_check', { pw: 'wrong' })).error).toBe('locked');
    expect((await call<Err>('lab_admin_check', { pw: PW })).error).toBe('locked');
    expect((await call<Err>('lab_admin_overview', { pw: PW })).error).toBe('locked');
    await db.pg.exec(`update lab.admin_guard set locked_until = now() - interval '1 second'`);
    expect((await call<{ ok?: boolean }>('lab_admin_check', { pw: PW })).ok).toBe(true);
    // 成功後計數歸零
    expect((await db.pg.query('select count(*)::int as n from lab.admin_guard')).rows[0]).toEqual({ n: 0 });
  });

  it('密碼鎖只鎖那個來源：認 cf-connecting-ip，再來是 x-forwarded-for 的最後一段；自己亂填前面幾段沒有用', async () => {
    const ip = async (headers: unknown) =>
      (await db.pg.transaction(async (tx) => {
        await tx.query(`select set_config('request.headers', $1, true)`, [headers === undefined ? '' : JSON.stringify(headers)]);
        return (await tx.query<{ ip: string }>('select lab.client_ip() as ip')).rows[0];
      })).ip;
    expect(await ip({ 'cf-connecting-ip': '1.1.1.1', 'x-forwarded-for': '9.9.9.9, 2.2.2.2' })).toBe('1.1.1.1');
    expect(await ip({ 'x-forwarded-for': '9.9.9.9, 2.2.2.2' })).toBe('2.2.2.2');
    expect(await ip({ 'x-forwarded-for': '2.2.2.2' })).toBe('2.2.2.2');
    expect(await ip({ 'cf-connecting-ip': '', 'x-forwarded-for': '' })).toBe('-');
    expect(await ip({})).toBe('-');
    expect(await ip(undefined)).toBe('-');

    const from = async (forwarded: string, pw: string) =>
      (await (await fetch(`${base}/rest/v1/rpc/lab_admin_check`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': forwarded }, body: JSON.stringify({ pw }),
      })).json()) as Err & { ok?: boolean };
    // 每次都假裝自己是助教（7.7.7.7）：鎖的是真正的來源 6.6.6.6
    for (let i = 0; i < 9; i++) expect((await from('7.7.7.7, 6.6.6.6', 'wrong')).message).toBe('密碼不對，再試一次');
    expect((await from('7.7.7.7, 6.6.6.6', 'wrong')).error).toBe('locked');
    expect((await from('6.6.6.6', PW)).error).toBe('locked');
    expect((await from('7.7.7.7', PW)).ok).toBe(true);
  });

  it('取消封盤後，正在報告的組接著計時（封盤期間不算）；暗盤自動封盤的走勢點落在倒數結束那一刻', async () => {
    await phase('wed', 'open');
    await present('wed', '第2組');
    // 假裝已經報告 2 分鐘、封盤了 5 分鐘
    await db.pg.exec(`update lab.course set presenting_at = now() - interval '2 minutes' where course = 'wed'`);
    await phase('wed', 'close');
    await db.pg.exec(`update lab.course set closed_at = now() - interval '5 minutes',
                        presenting_at = presenting_at - interval '5 minutes' where course = 'wed'`);
    await phase('wed', 'reopen');
    const s = await state();
    const elapsed = s.now - (s.courses.wed.presenting?.startedAt ?? 0);
    expect(elapsed).toBeGreaterThan(110_000);
    expect(elapsed).toBeLessThan(140_000);
    // 還在簡報時段（2 分鐘 < 3 分鐘）：×1.4
    expect((await invest('丙', '第2組', 10 * W)).courses.wed?.weighted['第2組']).toBe(14 * W);

    await reset({ darkMs: 300 });
    await phase('wed', 'open');
    await phase('wed', 'dark');
    await sleep(900);
    const st = await state();
    expect(st.courses.wed.phase).toBe('closed');
    // 揭曉前封盤點不公開，直接查資料庫
    const last = (await db.pg.query<{ mark: string; t: number }>(
      `select h.mark, lab.ms(h.t) as t from lab.history h where h.course = 'wed' order by h.id desc limit 1`)).rows[0];
    expect(last.mark).toBe('close');
    expect(Number(last.t)).toBe(st.courses.wed.closedAt);
  });
});
