// 業師分數的儲存佇列：每按一次就存一次；斷網時留在裝置裡，恢復後自動補送。
// - 同一格只送最後一次的值；一次只送一筆
// - 每一筆帶著按下去的時間（at），先按的補送不會蓋掉後來改的（伺服器會比時間）
// - 同一個瀏覽器的分頁共用一份：寫入前先讀回來合併，只刪掉自己送成功的那一筆
import type { CourseId } from '../shared/types.ts';
import type { ScoreItem } from '../shared/score.ts';

export interface PendingScore {
  course: CourseId;
  group: string;
  item: ScoreItem;
  value: number | null;
  /** 按下去的時間（伺服器時間，毫秒）；舊版留下來的是 0 */
  at: number;
  /** 按的時候是第幾輪：彩排是 0，正式評分是開始的毫秒 */
  round?: number;
}
export type SendResult = 'ok' | 'retry' | 'reject';

export interface QueueOptions {
  /** 送一筆：ok＝存好了、retry＝連不上（留著再試）、reject＝伺服器不收（丟掉，畫面回到伺服器的值） */
  send: (p: PendingScore) => Promise<SendResult>;
  onChange: () => void;
  /** 另一個分頁送完了這幾筆 */
  onGone?: (done: PendingScore[]) => void;
  load: () => string | null;
  store: (value: string | null) => void;
  retryMs?: number;
  /** 另一個分頁剛按的：等這麼久還在才幫忙送（通常它自己馬上就送完了；送兩次也沒關係，伺服器會比時間） */
  adoptMs?: number;
}

type Cells = Map<string, PendingScore>;
export const cellKey = (p: { course: CourseId; group: string; item: ScoreItem }) => `${p.course}|${p.item}|${p.group}`;

/** 同一格留最晚按的那一筆，並排到最後（保留按的順序） */
function put(cells: Cells, p: PendingScore) {
  const k = cellKey(p);
  const old = cells.get(k);
  if (old && old.at > p.at) return;
  cells.delete(k);
  cells.set(k, p);
}

/** 存在裝置裡的清單 → 每格一筆；存壞了就當作沒有 */
export function parseScores(text: string | null): Cells {
  const cells: Cells = new Map();
  try {
    const list = JSON.parse(text ?? '[]') as PendingScore[];
    if (Array.isArray(list)) for (const p of list) if (p && p.group && p.item && p.course) put(cells, { ...p, at: Number(p.at) || 0 });
  } catch {
    // 不是 JSON
  }
  return cells;
}
export const stringifyScores = (cells: Cells): string | null => (cells.size ? JSON.stringify([...cells.values()]) : null);

export class SaveQueue {
  /** 還沒送出去的（自己的＋其他分頁留下的） */
  private pending: Cells;
  /** 這個分頁按的、還沒送完的。裝置存不進去時也不會不見 */
  private own: Cells = new Map();
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private opts: QueueOptions;
  private lastAt = 0;
  /** 裝置存得進去（私密瀏覽、空間滿了就只靠記憶體） */
  private durable = true;
  /** 上一次送出失敗（連不上），還在等著重送 */
  offline = false;

  constructor(opts: QueueOptions) {
    this.opts = opts;
    this.pending = parseScores(opts.load());
  }

  get size(): number {
    return this.pending.size;
  }

  /** 還沒送出去的值；沒有就是 undefined */
  peek(course: CourseId, group: string, item: ScoreItem): number | null | undefined {
    const p = this.pending.get(cellKey({ course, group, item }));
    return p ? p.value : undefined;
  }

  push(p: PendingScore) {
    // 校時會讓時鐘往回跳一點：後按的一定比先按的晚
    const newest = Math.max(this.lastAt, this.pending.get(cellKey(p))?.at ?? 0);
    const q = { ...p, at: Math.max(Math.round(p.at), newest + 1) };
    this.lastAt = q.at;
    put(this.own, q);
    this.write(() => {});
    this.opts.onChange();
    // 正在等著幫別的分頁送：不用等了
    if (!this.offline) this.clearTimer();
    void this.run();
  }

  /** 恢復連線、回到畫面時馬上再試一次（其他分頁留下的也送） */
  kick() {
    this.clearTimer();
    this.pending = this.merged();
    void this.run(true);
  }

  stop() {
    this.stopped = true;
    this.clearTimer();
  }

  /** 另一個分頁改了共用的清單（storage 事件的 oldValue、newValue） */
  changed(before: string | null, after: string | null) {
    const now = parseScores(after);
    // 同一格在別的分頁又改過：自己手上的舊值不用送了。
    // 只是不見了就還是自己再送一次：不一定是送完了，也可能兩個分頁剛好同時寫、被蓋掉
    for (const [k, p] of now) if ((this.own.get(k)?.at ?? p.at) < p.at) this.own.delete(k);
    this.pending = this.merged();
    if (this.pending.size === 0) this.offline = false;
    const gone = [...parseScores(before)].filter(([k]) => !this.pending.has(k)).map(([, p]) => p);
    if (gone.length) this.opts.onGone?.(gone);
    this.opts.onChange();
    if (this.pending.size && !this.running && !this.timer && !this.stopped) this.later(this.opts.adoptMs ?? 3000);
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private later(ms: number) {
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run(true);
    }, ms);
  }

  /** 共用的清單＋自己還沒送完的 */
  private merged(): Cells {
    const cells = this.durable ? parseScores(this.opts.load()) : new Map(this.pending);
    for (const p of this.own.values()) put(cells, p);
    return cells;
  }

  /** 讀回來合併 → 改 → 寫回去，不會蓋掉其他分頁剛存的 */
  private write(change: (cells: Cells) => void) {
    const cells = this.merged();
    change(cells);
    const text = stringifyScores(cells);
    this.opts.store(text);
    this.durable = this.opts.load() === text;
    this.pending = cells;
  }

  /** 這一筆處理完了。送的途中又按了新的值：那一筆留著繼續送 */
  private done(p: PendingScore) {
    const k = cellKey(p);
    if (this.own.get(k)?.at === p.at) this.own.delete(k);
    this.write((cells) => {
      if (cells.get(k)?.at === p.at) cells.delete(k);
    });
  }

  /** all：其他分頁留下的也送；不然只送這個分頁按的 */
  private async run(all = false) {
    if (this.running || this.stopped || this.timer) return;
    this.running = true;
    try {
      while (this.pending.size && !this.stopped) {
        const p = [...this.own.values(), ...(all ? this.pending.values() : [])][0];
        if (!p) {
          this.later(this.opts.adoptMs ?? 3000);
          break;
        }
        let r: SendResult;
        try {
          r = await this.opts.send(p);
        } catch {
          r = 'retry';
        }
        if (r === 'retry') {
          this.offline = true;
          if (!this.stopped) this.later(this.opts.retryMs ?? 2000);
          break;
        }
        this.offline = false;
        this.done(p);
        this.opts.onChange();
      }
    } finally {
      this.running = false;
      this.opts.onChange();
    }
  }
}
