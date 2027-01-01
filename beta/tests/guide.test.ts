// 開盤前的投資說明：放第幾頁（後台、場控台誰最後按聽誰的）、開盤就收起來、第 3 頁的示範動畫
import { describe, expect, it } from 'vitest';
import { canGuide, GUIDE_PAGES, guidePage, guideStale, packGuide, POP_MS, SIM_GROUPS, SIM_PEOPLE, SIM_ROW, SIM_SPEED, simAt } from '../shared/guide.ts';
import { BUDGET } from '../shared/rules.ts';
import type { AdminOverview, PublicState } from '../shared/types.ts';
import { call, phase, PW, useInvestServer, type Err } from './kit.ts';

const state = (mode: string, step = 0, phase = 'pending', active = 'wed') => ({ stage: { mode, step }, active, courses: { [active]: { phase } } }) as unknown as PublicState;
const NOW = new Date(2027, 0, 14, 12, 57).getTime();
const MIN = 60_000;

describe('現在放第幾頁', () => {
  it('沒有人選就照後台；場控台選了照場控台，也可以收起來', () => {
    expect(guidePage(null, state('market'), NOW)).toBeNull();
    expect(guidePage(null, state('guide', 1), NOW)).toBe(1);
    for (const at of [state('market'), state('guide', 1)]) {
      for (const p of [0, 1, 2, null]) expect(guidePage(packGuide(p, at, NOW), at, NOW + MIN)).toBe(p);
    }
  });
  it('後台後來又按了、換場次、開盤、隔天：場控台之前選的不算', () => {
    const saved = packGuide(2, state('market'), NOW);
    expect(guidePage(saved, state('guide', 0), NOW)).toBe(0);
    expect(guidePage(packGuide(2, state('guide', 0), NOW), state('guide', 1), NOW)).toBe(1);
    expect(guidePage(saved, state('market', 0, 'pending', 'thu'), NOW)).toBeNull();
    expect(guidePage(saved, state('market', 0, 'open'), NOW)).toBeNull();
    expect(guidePage(saved, state('market'), NOW + 24 * 60 * MIN)).toBeNull();
  });
  it('開盤以後、頒獎、總結、散場都不能放', () => {
    for (const s of [state('guide', 1, 'open'), state('market', 0, 'closed'), state('awards'), state('summary'), state('end')]) {
      expect(canGuide(s)).toBe(false);
      expect(guidePage(packGuide(1, s, NOW), s, NOW)).toBeNull();
    }
  });
  it('看不懂的內容當作沒選', () => {
    for (const v of ['', 'x', '9|market:0:wed:pending|' + NOW, '1|market:0:wed:pending|x']) expect(guidePage(v, state('market'), NOW)).toBeNull();
  });
  it('過去的會清掉，但剛選的先留著：別的視窗可能還沒跟上後台', () => {
    const saved = packGuide(2, state('guide', 0), NOW);
    expect(guideStale(saved, state('guide', 0), NOW + MIN)).toBe(false);
    expect(guideStale(saved, state('market'), NOW + 1000)).toBe(false);
    expect(guideStale(saved, state('market'), NOW + MIN)).toBe(true);
  });
});

describe('示範動畫', () => {
  const bets = simAt(0).bets;
  it('每個人最多投 100 萬、不投自己組，很多人在投', () => {
    for (let p = 0; p < SIM_PEOPLE; p++) {
      const mine = bets.filter((b) => b.person === p);
      expect(mine.reduce((s, b) => s + b.amount, 0)).toBeLessThanOrEqual(BUDGET);
      expect(mine.some((b) => b.group === p % SIM_GROUPS.length)).toBe(false);
    }
    expect(bets.length).toBeGreaterThan(150);
  });
  it('一開始是空的，越投越多，名次會換人；演完從頭再來', () => {
    expect(simAt(0).pc.groups.every((g) => g.total === 0)).toBe(true);
    const frames = Array.from({ length: 50 }, (_, s) => simAt(s * 1000));
    const sum = frames.map((f) => f.pc.groups.reduce((s, g) => s + g.total!, 0));
    for (let i = 1; i < sum.length; i++) expect(sum[i]).toBeGreaterThanOrEqual(sum[i - 1]);
    expect(new Set(frames.slice(5).map((f) => f.pc.groups.find((g) => g.rank === 1)!.id)).size).toBeGreaterThan(1);
    expect(frames[49].pc.groups.every((g) => g.total! > 0)).toBe(true);
    expect(simAt(51_000).count).toBe(0);
  });
  it('泡泡不會疊在隔壁的上面', () => {
    const pops = bets.filter((b) => b.pop);
    expect(pops.length).toBeGreaterThan(100);
    for (const a of pops) {
      for (const b of pops) {
        if (a === b || Math.floor(a.person / SIM_ROW) !== Math.floor(b.person / SIM_ROW) || Math.abs(a.person - b.person) > 2) continue;
        expect(Math.abs(a.at - b.at)).toBeGreaterThanOrEqual(POP_MS * SIM_SPEED);
      }
    }
  });
});

describe('後台選頁', () => {
  useInvestServer();
  const stage = (action: string, step?: number, pw = PW) => call<AdminOverview & Err>('lab_admin_stage', { pw, action, step });
  const now = async () => (await call<PublicState>('lab_state', {})).stage;

  it('直接點第幾頁，所有人看到同一頁；收起來回到盤況', async () => {
    for (const step of [0, 2, 1]) {
      expect((await stage('guide', step)).stage).toMatchObject({ mode: 'guide', step, total: GUIDE_PAGES.length });
      expect(await now()).toEqual({ mode: 'guide', step, total: 3, scene: null });
    }
    await stage('guide', 99);
    expect((await now()).step).toBe(2);
    await stage('market');
    expect((await now()).mode).toBe('market');
    expect((await stage('guide', 0, '不對')).error).toBe('unauthorized');
  });

  it('按開盤自動收起來；開盤後不能再放，也不會蓋掉頒獎', async () => {
    await stage('guide', 1);
    await phase('wed', 'open');
    expect((await now()).mode).toBe('market');
    expect((await stage('guide', 0)).error).toBe('bad_stage');
    await phase('wed', 'close');
    expect((await stage('guide', 0)).error).toBe('bad_stage');
    await stage('awards');
    expect((await stage('guide', 0)).error).toBe('bad_stage');
    expect((await now()).mode).toBe('awards');
  });

  it('說明放到一半切到已經封盤的那一場：大螢幕是盤況，不是說明', async () => {
    await phase('thu', 'open');
    await phase('thu', 'close');
    await stage('guide', 1);
    await call('lab_admin_set_active', { pw: PW, course: 'thu' });
    expect((await now()).mode).toBe('market');
  });
});
