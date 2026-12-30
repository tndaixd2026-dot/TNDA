// 業師分數的儲存佇列：斷線補送、兩個分頁共用同一份、先按的不能蓋掉後按的。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseScores, SaveQueue, type PendingScore, type SendResult } from '../src/save-queue.ts';

const G = '第3組：慢慢郵局';
const press = (item: PendingScore['item'], value: number | null, at: number, group = G): PendingScore => ({ course: 'wed', group, item, value, at, round: 0 });
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

/** 一個瀏覽器：分頁共用同一份 localStorage，改了會通知「其他」分頁 */
class Device {
  value: string | null = null;
  full = false;
  tabs: { q: SaveQueue; net: { up: boolean }; sent: PendingScore[]; gone: PendingScore[] }[] = [];
  /** 伺服器：照 lab_judge_save 的規則，比那一格早的不存 */
  server = new Map<string, { value: number | null; at: number }>();
  refuse: ((p: PendingScore) => boolean) | null = null;

  write(from: SaveQueue | null, v: string | null) {
    if (this.full && v !== null) return;
    const before = this.value;
    if (before === v) return;
    this.value = v;
    for (const t of this.tabs) if (t.q !== from) queueMicrotask(() => t.q.changed(before, v));
  }
  open(up = true) {
    const net = { up };
    const sent: PendingScore[] = [];
    const gone: PendingScore[] = [];
    const q: SaveQueue = new SaveQueue({
      load: () => this.value,
      store: (v) => this.write(q, v),
      onChange: () => {},
      onGone: (done) => gone.push(...done),
      send: async (p): Promise<SendResult> => {
        await new Promise((r) => setTimeout(r, 20));
        if (!net.up) return 'retry';
        if (this.refuse?.(p)) return 'reject';
        sent.push(p);
        const k = `${p.course}|${p.item}|${p.group}`;
        const old = this.server.get(k);
        if (!old || p.at >= old.at) this.server.set(k, { value: p.value, at: p.at });
        return 'ok';
      },
    });
    const tab = { q, net, sent, gone };
    this.tabs.push(tab);
    q.kick();
    return tab;
  }
  close(tab: { q: SaveQueue }) {
    tab.q.stop();
    this.tabs = this.tabs.filter((t) => t.q !== tab.q);
  }
  score(item: PendingScore['item'], group = G) {
    return this.server.get(`wed|${item}|${group}`)?.value;
  }
}

let d: Device;
beforeEach(() => {
  vi.useFakeTimers();
  d = new Device();
});
afterEach(() => {
  for (const t of d.tabs) t.q.stop();
  vi.useRealTimers();
});

describe('一個分頁', () => {
  it('按了就送；送完清空', async () => {
    const a = d.open();
    a.q.push(press('creative', 85, 1000));
    expect(a.q.peek('wed', G, 'creative')).toBe(85);
    expect(parseScores(d.value).size).toBe(1);
    await tick(50);
    expect(d.score('creative')).toBe(85);
    expect(a.q.size).toBe(0);
    expect(d.value).toBeNull();
  });

  it('送的途中又按了新的值：新的也會送', async () => {
    const a = d.open();
    a.q.push(press('creative', 85, 1000));
    await tick(5);
    a.q.push(press('creative', 86, 1100));
    await tick(100);
    expect(a.sent.map((p) => p.value)).toEqual([85, 86]);
    expect(d.score('creative')).toBe(86);
    expect(a.q.size).toBe(0);
  });

  it('校時讓時鐘往回跳：後按的時間還是比較晚', async () => {
    const a = d.open(false);
    a.q.push(press('creative', 85, 2000));
    a.q.push(press('creative', 60, 1400.5));
    a.q.push(press('visual', 70, 1400));
    const at = [...parseScores(d.value).values()].map((p) => [p.item, p.value, p.at]);
    expect(at).toEqual([
      ['creative', 60, 2001],
      ['visual', 70, 2002],
    ]);
  });

  it('斷線時留著，恢復後補送；重新整理也還在', async () => {
    const a = d.open(false);
    a.q.push(press('creative', 95, 1000));
    a.q.push(press('visual', null, 1001));
    await tick(50);
    expect(a.q.offline).toBe(true);
    expect(a.q.size).toBe(2);
    d.close(a);
    const b = d.open();
    expect(b.q.peek('wed', G, 'visual')).toBeNull();
    await tick(100);
    expect(d.score('creative')).toBe(95);
    expect(d.score('visual')).toBeNull();
    expect(d.value).toBeNull();
  });

  it('伺服器不收的丟掉，後面的繼續送', async () => {
    d.refuse = (p) => p.item === 'creative';
    const a = d.open();
    a.q.push(press('creative', 95, 1000));
    a.q.push(press('visual', 80, 1001));
    await tick(100);
    expect(a.q.size).toBe(0);
    expect(d.score('visual')).toBe(80);
    expect(d.value).toBeNull();
  });

  it('裝置存不進去（私密瀏覽、空間滿了）：靠記憶體照樣送完，不會重複送個不停', async () => {
    d.full = true;
    const a = d.open(false);
    a.q.push(press('creative', 95, 1000));
    a.q.push(press('visual', 80, 1001));
    await tick(50);
    expect(a.q.size).toBe(2);
    a.net.up = true;
    await tick(2100);
    expect(a.sent.map((p) => p.item)).toEqual(['creative', 'visual']);
    expect(a.q.size).toBe(0);
  });

  it('存壞的、舊版沒有時間的資料也讀得進來', () => {
    expect(parseScores('{oops').size).toBe(0);
    expect(parseScores('[null,{"course":"wed"}]').size).toBe(0);
    const old = parseScores(JSON.stringify([{ course: 'wed', group: G, item: 'creative', value: 70 }]));
    expect([...old.values()][0].at).toBe(0);
  });
});

describe('兩個分頁', () => {
  it('另一個分頁存好一筆，不會把這邊還沒送的清掉；這邊關掉之後重開會補送', async () => {
    const a = d.open(false);
    const b = d.open();
    a.q.push(press('creative', 85, 1000));
    a.q.push(press('visual', 80, 1001));
    a.q.push(press('experience', 90, 1002));
    await tick(10);
    b.q.push(press('creative', 75, 1100, '第1組：會呼吸的牆'));
    d.close(a);
    d.close(b);
    await tick(100);
    expect([...parseScores(d.value).values()].filter((p) => p.group === G)).toHaveLength(3);
    const c = d.open();
    await tick(200);
    expect(['creative', 'visual', 'experience'].map((i) => d.score(i as PendingScore['item']))).toEqual([85, 80, 90]);
    expect(c.q.size).toBe(0);
  });

  it('這邊斷線，另一個分頁等一下就幫忙送完；這邊恢復後再送一次也不會變', async () => {
    const a = d.open(false);
    const b = d.open();
    a.q.push(press('creative', 85, 1000));
    await tick(10);
    // 剛按的先等它自己送
    expect(b.q.peek('wed', G, 'creative')).toBe(85);
    await tick(500);
    expect(b.sent).toHaveLength(0);
    await tick(3000);
    expect(b.sent).toHaveLength(1);
    expect(d.score('creative')).toBe(85);
    expect(d.value).toBeNull();
    // 後來在別的分頁改了：這邊恢復後補送的舊值不算
    b.q.push(press('creative', 60, 9000));
    a.net.up = true;
    await tick(3000);
    expect(d.score('creative')).toBe(60);
    expect([a.q.size, b.q.size, d.value]).toEqual([0, 0, null]);
  });

  it('另一個分頁存好了：通知這邊換成新的分數', async () => {
    const a = d.open();
    const b = d.open();
    b.q.push(press('creative', 75, 1000));
    await tick(100);
    expect(a.gone.map((p) => p.value)).toEqual([75]);
    expect(a.q.size).toBe(0);
  });

  it('平常各送各的，不會兩邊都送', async () => {
    const a = d.open();
    const b = d.open();
    for (let i = 0; i < 5; i++) {
      a.q.push(press('creative', 80 + i, 1000 + i * 90));
      await tick(90);
    }
    await tick(4000);
    expect(a.sent).toHaveLength(5);
    expect(b.sent).toHaveLength(0);
    expect(b.q.size).toBe(0);
  });

  it('同一格：另一個分頁後來改的留著，這邊的舊值不再送', async () => {
    const a = d.open(false);
    const b = d.open();
    a.q.push(press('creative', 95, 1000));
    await tick(10);
    b.q.push(press('creative', 75, 5000));
    await tick(100);
    expect(d.score('creative')).toBe(75);
    expect(a.q.size).toBe(0);
    a.net.up = true;
    await tick(3000);
    expect(d.score('creative')).toBe(75);
  });

  it('兩台裝置（不共用儲存空間）：斷線那台晚補送的舊值，伺服器用按下的時間擋掉', async () => {
    const other = new Device();
    other.server = d.server;
    const a = d.open(false);
    const b = other.open();
    a.q.push(press('creative', 95, 1000));
    b.q.push(press('creative', 75, 5000));
    await tick(50);
    a.net.up = true;
    await tick(3000);
    expect(a.sent.map((p) => p.at)).toEqual([1000]);
    expect(d.score('creative')).toBe(75);
    b.q.stop();
  });

  it('兩個分頁同時寫、其中一筆被蓋掉：這個分頁還是會送', async () => {
    const a = d.open(false);
    a.q.push(press('creative', 95, 1000));
    await tick(50);
    // 另一個分頁沒讀到 a 剛寫的，整份蓋掉
    d.write(null, JSON.stringify([press('visual', 60, 1001)]));
    await tick(1);
    expect(a.q.size).toBe(2);
    a.net.up = true;
    await tick(3000);
    expect([d.score('creative'), d.score('visual')]).toEqual([95, 60]);
    expect(d.value).toBeNull();
  });
});
