// 投資畫面下面那排小人物：這一場登入過的人一人一個，只有大頭，沒有名字。有人投資，那個人就跳一下。
// 這裡決定排幾排、誰要跳、要不要跳出金額；畫面在 src/ui/Crowd.tsx。

export interface CrowdPerson {
  /** 號碼，先登入的小 */
  n: number;
  /** 大頭；null＝沒有大頭，放小雞。資料庫只在第一次送，之後由 useCrowd 補上 */
  face?: string | null;
  /** 最近投的那一筆的流水號，投一次就變大。暗盤只有這個，沒有組別和金額 */
  bet?: number;
  group?: string;
  amount?: number;
}

/** 正在反應的人 */
export interface CrowdAct {
  bet: number;
  group?: string;
  amount?: number;
  at: number;
  /** 要不要跳出金額：附近已經有一個時只跳人，才不會疊在一起 */
  pop: boolean;
}

export interface CrowdState {
  people: CrowdPerson[];
  acts: Map<number, CrowdAct>;
}

/** 一排最多幾個；超過兩排時，每排再擠一點，不會變成三排 */
export const CROWD_ROW = 24;
/** 跳起來、泡泡留多久（和 crowd.css 的動畫一樣長） */
export const CROWD_MS = 1600;
/** 泡泡大約三個人寬 */
const POP_COLS = 3.5;

/** 排成幾個一排。先站前排（下面），站滿了才站後排，兩排都置中 */
export function crowdRows<T>(people: T[]): { cols: number; back: T[]; front: T[] } {
  const cols = Math.max(CROWD_ROW, Math.ceil(people.length / 2));
  return { cols, front: people.slice(0, cols), back: people.slice(cols) };
}

/** 每個人站在第幾格（離中間幾格） */
function spots(people: CrowdPerson[]): Map<number, number> {
  const { front, back } = crowdRows(people);
  return new Map([front, back].flatMap((row) => row.map((p, i) => [p.n, i - (row.length - 1) / 2] as const)));
}

/** 收到新的一份：誰的流水號變大，誰就要跳。第一份，或整批都換了人（換場次、重來）時，以前投的不算 */
export function nextCrowd(prev: CrowdState | null, people: CrowdPerson[], now: number): CrowdState {
  const before = new Map(prev?.people.map((p) => [p.n, p]));
  const fresh = !people.some((p) => before.has(p.n));
  const acts = new Map<number, CrowdAct>();
  const at = spots(people);
  const merged = people.map((p): CrowdPerson => {
    const old = before.get(p.n);
    const act = prev?.acts.get(p.n);
    if (act) acts.set(p.n, act);
    return { ...p, face: p.face === undefined ? old?.face : p.face, bet: Math.max(p.bet ?? 0, old?.bet ?? 0) };
  });
  if (fresh) return { people: merged, acts };
  for (const p of people) {
    if (!p.bet || p.bet <= (before.get(p.n)?.bet ?? 0)) continue;
    const busy = [...acts].some(([n, a]) => a.pop && n !== p.n && now - a.at < CROWD_MS && Math.abs((at.get(n) ?? 99) - (at.get(p.n) ?? 0)) < POP_COLS);
    acts.set(p.n, { bet: p.bet, group: p.group, amount: p.amount, at: now, pop: !busy });
  }
  return { people: merged, acts };
}

/** 已經有大頭的最大號碼：資料庫只送這之後的。中間有人還沒有（兩個人同時登入時，號碼大的可能先到），就從那個人開始重拿 */
export function facesSeen(people: CrowdPerson[]): number {
  const missing = people.find((p) => p.face === undefined);
  return missing ? missing.n - 1 : (people.at(-1)?.n ?? 0);
}
