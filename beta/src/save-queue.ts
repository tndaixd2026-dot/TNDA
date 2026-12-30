// 業師分數的儲存佇列：每按一次就存一次；斷網時留在手機裡，恢復後自動補送。
// 同一格只送最後一次的值；一次只送一筆，所以伺服器收到的順序和按的順序相同。
import type { CourseId } from '../shared/types.ts';
import type { ScoreItem } from '../shared/score.ts';

export interface PendingScore {
  course: CourseId;
  group: string;
  item: ScoreItem;
  value: number | null;
}
export type SendResult = 'ok' | 'retry' | 'reject';

export interface QueueOptions {
  /** 送一筆：ok＝存好了、retry＝連不上（留著再試）、reject＝伺服器不收（丟掉，畫面回到伺服器的值） */
  send: (p: PendingScore) => Promise<SendResult>;
  onChange: () => void;
  load: () => string | null;
  store: (value: string | null) => void;
  retryMs?: number;
}

const keyOf = (p: { course: CourseId; group: string; item: ScoreItem }) => `${p.course}|${p.item}|${p.group}`;

export class SaveQueue {
  private pending = new Map<string, PendingScore>();
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private opts: QueueOptions;
  /** 上一次送出失敗（連不上），還在等著重送 */
  offline = false;

  constructor(opts: QueueOptions) {
    this.opts = opts;
    try {
      const saved = JSON.parse(opts.load() ?? '[]') as PendingScore[];
      if (Array.isArray(saved)) for (const p of saved) if (p && p.group && p.item && p.course) this.pending.set(keyOf(p), p);
    } catch {
      // 存壞了就當作沒有
    }
  }

  get size(): number {
    return this.pending.size;
  }

  /** 還沒送出去的值；沒有就是 undefined */
  peek(course: CourseId, group: string, item: ScoreItem): number | null | undefined {
    const p = this.pending.get(keyOf({ course, group, item }));
    return p ? p.value : undefined;
  }

  push(p: PendingScore) {
    const k = keyOf(p);
    // 重新排到最後：保留按的順序
    this.pending.delete(k);
    this.pending.set(k, p);
    this.persist();
    this.opts.onChange();
    void this.run();
  }

  /** 恢復連線、回到畫面時馬上再試一次 */
  kick() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    void this.run();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private persist() {
    this.opts.store(this.pending.size ? JSON.stringify([...this.pending.values()]) : null);
  }

  private async run() {
    if (this.running || this.stopped || this.timer) return;
    this.running = true;
    try {
      while (this.pending.size && !this.stopped) {
        const [k, p] = this.pending.entries().next().value as [string, PendingScore];
        let r: SendResult;
        try {
          r = await this.opts.send(p);
        } catch {
          r = 'retry';
        }
        if (r === 'retry') {
          this.offline = true;
          this.timer = setTimeout(() => {
            this.timer = null;
            void this.run();
          }, this.opts.retryMs ?? 2000);
          break;
        }
        this.offline = false;
        // 送的途中又按了新的值：那一筆留著繼續送
        if (this.pending.get(k) === p) this.pending.delete(k);
        this.persist();
        this.opts.onChange();
      }
    } finally {
      this.running = false;
      this.opts.onChange();
    }
  }
}
