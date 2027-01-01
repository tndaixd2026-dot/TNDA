// 開盤前的投資說明（大螢幕 3 頁）：頁名、場控台選的頁數怎麼記、第 3 頁的示範動畫。
// 示範動畫全部在瀏覽器裡算，不碰真的投資資料。
import { PRESENT_WINDOW_MS, BUDGET, competitionRanks, stageAt } from './rules.ts';
import type { HistoryPoint, PublicCourse, PublicState } from './types.ts';

export const GUIDE_PAGES = ['怎麼投', '怎麼算', '大家一起投'] as const;

// ---------- 現在放第幾頁 ----------
// 後台選的存在伺服器，LED 牆、電視、別台電腦都會換。場控台不用登入，選的只影響這台電腦的視窗。
// 兩邊都按過時，聽最後按的：場控台選的同時記下後台那時候在哪裡，後台一動（換頁、收起來、開盤、切場次）就不算。

/** 後台現在在哪裡 */
export const guideSpot = (pub: PublicState) => [pub.stage.mode, pub.stage.step, pub.active, pub.courses[pub.active].phase].join(':');

/** 只有開盤前能放，頒獎、總結、散場時也不行 */
export const canGuide = (pub: PublicState) => (pub.stage.mode === 'market' || pub.stage.mode === 'guide') && pub.courses[pub.active].phase === 'pending';

/** 場控台選的：第幾頁（0 起算，null＝收起來）、那時候後台在哪裡、什麼時候選的 */
export const packGuide = (page: number | null, pub: PublicState, at: number) => [page ?? 'off', guideSpot(pub), at].join('|');

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/** 現在該放第幾頁（0 起算）；null＝沒有在放說明 */
export function guidePage(saved: string | null, pub: PublicState, now: number): number | null {
  if (!canGuide(pub)) return null;
  const [page, spot, at] = (saved ?? '').split('|');
  if (spot === guideSpot(pub) && sameDay(Number(at), now)) return page in GUIDE_PAGES ? Number(page) : null;
  return pub.stage.mode === 'guide' ? pub.stage.step : null;
}

/** 場控台選的已經過去了，可以清掉：不清的話，後台收起來以後又會跳回來。剛選的先留著，別的視窗可能晚一秒才跟上後台 */
export function guideStale(saved: string, pub: PublicState, now: number): boolean {
  const [, spot, at] = saved.split('|');
  return spot !== guideSpot(pub) && now - Number(at) > 5000;
}

// ---------- 第 3 頁：很多人同時投 ----------

/** 幾個人在投 */
export const SIM_PEOPLE = 48;
/** 一組上台 16 分鐘，示範加快 20 倍 */
export const SIM_SPEED = 20;
/** 多演 1 分鐘再從頭來，看得到最後的排行 */
const SIM_MS = PRESENT_WINDOW_MS + 60_000;
/** 示範裡的時鐘從 13:05 開始 */
const SIM_START = Date.UTC(2027, 0, 14, 5, 5);
/** 5 組：和先上場的 VSAI 一樣多，字才能放大到最後一排看得到 */
export const SIM_GROUPS = ['A組', 'B組', 'C組', 'D組', 'E組'];
/** 在台上的那一組 */
const ON_STAGE = 3;

export interface SimBet {
  /** 示範裡的時間：從開始算起 */
  at: number;
  person: number;
  /** 投給第幾組 */
  group: number;
  amount: number;
  /** 要不要跳出「D +20」：隔壁的泡泡還在時就不跳，才不會疊在一起（兩排的泡泡在同一個高度） */
  pop: boolean;
}

/** 兩排小雞，一排幾個 */
export const SIM_ROW = 24;
/** 泡泡留多久（真的時間） */
export const POP_MS = 1400;

/** 每次都一樣的亂數：LED 牆和電視演的是同一段 */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeBets(): SimBet[] {
  const r = rng(114);
  const pick = <T>(list: readonly T[]) => list[Math.floor(r() * list.length)];
  // 各組受歡迎的程度會變：有的一開始領先，有的後來追上，排行才會動
  const early = [4.5, 3, 1.2, 0.3, 2];
  const late = [0.2, 5, 12, 0.3, 1];
  const bets: SimBet[] = [];
  for (let person = 0; person < SIM_PEOPLE; person++) {
    const own = person % SIM_GROUPS.length;
    let left = BUDGET;
    for (let n = 0; n < 12 && left > 0; n++) {
      // 簡報時 ×1.4，投台上那一組的人最多
      const hot = own !== ON_STAGE && r() < 0.13;
      const at = Math.round((hot ? r() * 0.3 : r()) * PRESENT_WINDOW_MS);
      const odds = SIM_GROUPS.map((_, g) => (g === own ? 0 : early[g] + ((late[g] - early[g]) * at) / PRESENT_WINDOW_MS));
      let x = r() * odds.reduce((a, b) => a + b, 0);
      const group = hot ? ON_STAGE : odds.findIndex((o) => (x -= o) < 0);
      const amount = Math.min(left, pick([5, 10, 10, 10, 20, 30]) * 10_000);
      left -= amount;
      bets.push({ at, person, group, amount, pop: false });
    }
  }
  bets.sort((a, b) => a.at - b.at);
  for (const [i, b] of bets.entries()) {
    const near = (o: SimBet) => Math.abs((o.person % SIM_ROW) - (b.person % SIM_ROW)) < 3;
    b.pop = !bets.slice(0, i).some((o) => o.pop && b.at - o.at < POP_MS * SIM_SPEED && near(o));
  }
  return bets;
}

let cache: { bets: SimBet[]; points: HistoryPoint[] } | null = null;
function film() {
  if (cache) return cache;
  const bets = makeBets();
  const totals = Object.fromEntries(SIM_GROUPS.map((g) => [g, 0]));
  const points: HistoryPoint[] = [{ t: SIM_START, totals: { ...totals } }];
  for (const b of bets) {
    totals[SIM_GROUPS[b.group]] += b.amount * (b.group === ON_STAGE ? stageAt(b.at).weight : 1);
    points.push({ t: SIM_START + b.at, totals: { ...totals } });
  }
  return (cache = { bets, points });
}

export interface SimFrame {
  /** 演到第幾遍（0 起算） */
  round: number;
  /** 示範裡的時鐘 */
  now: number;
  /** 第 n 筆是示範時鐘的什麼時候 */
  at: (n: number) => number;
  pc: PublicCourse;
  points: HistoryPoint[];
  /** 到目前為止投了幾筆 */
  count: number;
  /** 每個人最近投的那一筆是第幾筆；還沒投過是 -1 */
  last: number[];
  bets: readonly SimBet[];
}

/** 打開這一頁 elapsedMs 之後的樣子；演完從頭再來 */
export function simAt(elapsedMs: number): SimFrame {
  const { bets, points } = film();
  const played = Math.max(0, elapsedMs) * SIM_SPEED;
  const t = played % SIM_MS;
  const after = bets.findIndex((b) => b.at > t);
  const count = after < 0 ? bets.length : after;
  const last = Array.from({ length: SIM_PEOPLE }, () => -1);
  const spent = Array.from({ length: SIM_PEOPLE }, () => 0);
  for (let i = 0; i < count; i++) {
    last[bets[i].person] = i;
    spent[bets[i].person] += bets[i].amount;
  }
  const totals = SIM_GROUPS.map((g) => points[count].totals[g]);
  const ranks = competitionRanks(totals);
  return {
    round: Math.floor(played / SIM_MS),
    now: SIM_START + t,
    at: (n) => SIM_START + bets[n].at,
    points: points.slice(0, count + 1),
    count,
    last,
    bets,
    pc: {
      course: 'wed',
      phase: 'open',
      openedAt: SIM_START,
      darkAt: null,
      darkEndsAt: null,
      closedAt: null,
      revealed: false,
      godRevealed: false,
      presenting: { group: SIM_GROUPS[ON_STAGE], startedAt: SIM_START },
      presented: {},
      angel: null,
      groups: SIM_GROUPS.map((id, i) => ({ id, total: totals[i], rank: ranks[i], members: 0, work: '', slogan: '', coverVer: null, memberNames: [] })),
      students: SIM_PEOPLE,
      joined: SIM_PEOPLE,
      fullyInvested: spent.filter((s) => s === BUDGET).length,
      results: null,
    },
  };
}
