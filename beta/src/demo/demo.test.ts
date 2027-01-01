// 示範版：瀏覽器裡的後端（core.ts）和跨裝置同步（sync.ts）。兩台「裝置」各有自己的 PGlite，共用一個假的文件庫。
import { gzipSync } from 'node:zlib';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromBase64, unboxWasm } from './assets.ts';
import { openCore, type Core, type CoreInit } from './core.ts';
import { createFakeStore } from './fake-db.ts';
import { inflateGzip } from './inflate.ts';
import { createSync, STALE_MS, type SyncState } from './sync.ts';
import { wasmBox } from './vite-plugin.ts';

type J = Record<string, any>;
// 每台「裝置」都要開一個資料庫，電腦忙的時候會慢一點
vi.setConfig({ testTimeout: 60_000 });
const PW = 'demo';
const opened: { pg: PGlite; stop: () => void }[] = [];
afterEach(async () => {
  for (const o of opened.splice(0)) {
    o.stop();
    await o.pg.close();
  }
});

let n = 0;
async function device(opts: { scene?: string; saved?: CoreInit['saved']; restart?: string; state?: SyncState | null; now?: () => number } = {}) {
  const pg = new PGlite();
  await pg.waitReady;
  const dev = ++n;
  const core: Core = await openCore(pg, { dev, scene: opts.scene ?? 'live', saved: opts.saved ?? null, restart: opts.restart });
  let replaced = 0;
  const sync = createSync({ engine: core, schema: core.schema, dev: `d${dev}`, state: opts.state, now: opts.now, flushMs: 10, onReplaced: () => replaced++ });
  opened.push({ pg, stop: sync.stop });
  // 和 engine.ts 的 demoFetch 一樣的接法
  async function call(fn: string, args: J = {}): Promise<J> {
    const res = await core.rpc(fn, args);
    if (res.reset) sync.startRound(String(args.scene));
    else if (res.dirty) void sync.local();
    return JSON.parse(res.body) as J;
  }
  const login = async (name: string, password: string) => (await call('lab_login', { name, password })).token as string;
  /** 同步的表內容（走勢、版本、登入狀態不算） */
  async function content() {
    const { rows } = await pg.query<{ r: J }>(`
      select jsonb_object_agg(t, v) as r from (
        select 'alloc' as t, (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from lab.alloc x) as v
        union all select 'lot', (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from lab.lot x)
        union all select 'score', (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from lab.score x)
        union all select 'peer_form', (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from lab.peer_form x)
        union all select 'peer_item', (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from lab.peer_item x)
        union all select 'placement', (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from lab.placement x)
        union all select 'account', (select jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text) from lab.account x)
        union all select 'course', (select jsonb_agg(to_jsonb(x) - 'dark_history_id' order by x.course) from lab.course x)
        union all select 'config', (select jsonb_agg(to_jsonb(x) - 'version') from lab.config x)
      ) q`);
    return rows[0].r;
  }
  return { pg, core, sync, call, login, content, replaced: () => replaced };
}
type Device = Awaited<ReturnType<typeof device>>;

async function until(check: () => Promise<boolean> | boolean, what: string, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`等不到：${what}`);
}
async function converged(a: Device, b: Device) {
  let same = 0;
  await until(async () => {
    same = JSON.stringify(await a.content()) === JSON.stringify(await b.content()) ? same + 1 : 0;
    return same >= 4;
  }, '兩台裝置內容一致').catch(async () => expect(await a.content()).toEqual(await b.content()));
}
const orderOf = async (d: Device, c: 'wed' | 'thu' = 'wed') => (await d.call('lab_state')).event.orders[c] as string[];
const total = async (d: Device, grp: string) =>
  ((await d.call('lab_state')).courses.wed.groups as J[]).find((g) => g.id === grp)!.total as number;

// 每個裝置都要開一個 PGlite：機器忙的時候會慢好幾倍
describe('瀏覽器裡的後端', { timeout: 90_000 }, () => {
  it('錯誤和 PostgREST 一樣：沒有這個函式、多的參數是 404；規則的錯誤是 200＋error', async () => {
    const d = await device();
    expect((await d.core.rpc('lab_nothing', {})).status).toBe(404);
    expect((await d.core.rpc('lab_state', { nope: 1 })).status).toBe(404);
    const bad = await d.core.rpc('lab_login', { name: '王小明', password: '9999' });
    expect(bad.status).toBe(200);
    expect(JSON.parse(bad.body)).toMatchObject({ error: expect.any(String), message: expect.any(String) });
    expect(await d.call('lab_admin_check', { pw: PW })).not.toHaveProperty('error');
  });

  it('七個身分都登得進去，業師評分後助教看得到', async () => {
    const d = await device();
    for (const [name, pw, role] of [
      ['王小明', '0101', 'student'],
      ['徐子軒', '0101', 'student'],
      ['業師A', '1001', 'mentor'],
      ['業師D', '1004', 'mentor'],
      ['巴菲特', '4001', 'guest'],
      ['測試老師', '2001', 'teacher'],
      ['測試助理', '3001', 'staff'],
    ]) {
      expect((await d.call('lab_me', { token: await d.login(name, pw) })).role).toBe(role);
    }
    const token = await d.login('業師A', '1001');
    const grp = (await orderOf(d))[2];
    await d.call('lab_judge_save', { token, course: 'wed', grp, item: 'creative', value: 88 });
    const sc = await d.call('lab_admin_scoring', { pw: PW });
    expect((sc.courses.wed.groups as J[]).find((g) => g.group === grp)!.cells['業師A'].creative).toBe(88);
  });

  it('存起來再打開：資料、登入狀態、走勢都還在；SQL 換版本就重新開始', async () => {
    const a = await device();
    const token = await a.login('王小明', '0101');
    const grp = (await orderOf(a))[2];
    await a.call('lab_invest', { token, course: 'wed', grp, amount: 300000 });
    const tables = JSON.parse(JSON.stringify(await a.core.dump(true)));
    const b = await device({ saved: { schema: a.core.schema, tables } });
    expect(b.core.restored).toBe(true);
    expect((await b.call('lab_me', { token })).courses.wed.alloc[grp]).toBe(300000);
    expect(await b.content()).toEqual(await a.content());
    const hist = (await b.call('lab_history')).wed as J[];
    expect(hist).toEqual((await a.call('lab_history')).wed);
    // 之後新增的走勢點 id 不會撞到
    await new Promise((r) => setTimeout(r, 1100));
    await b.call('lab_invest', { token, course: 'wed', grp, amount: 400000 });
    expect(((await b.call('lab_history')).wed as J[]).length).toBe(hist.length + 1);
    const c = await device({ saved: { schema: 'old', tables } });
    expect(c.core.restored).toBe(false);
  });

  it('放太久再打開：同一個情境重新開始，登入還在，台上那組的時間重新算', async () => {
    const a = await device();
    const token = await a.login('業師A', '1001');
    const grp = (await orderOf(a))[2];
    await a.call('lab_judge_save', { token, course: 'wed', grp, item: 'creative', value: 88 });
    // 上台時間退回三小時前
    await a.pg.exec(`update lab.course set presenting_at = presenting_at - interval '3 hours' where presenting_at is not null`);
    const tables = JSON.parse(JSON.stringify(await a.core.dump(true)));
    const b = await device({ saved: { schema: a.core.schema, tables }, restart: 'live' });
    expect(b.core.restored).toBe(true);
    const s = await b.call('lab_state');
    expect(s.now - s.courses.wed.presenting.startedAt).toBeLessThan(10 * 60_000);
    const me = await b.call('lab_judge', { token });
    expect(me).not.toHaveProperty('error');
    expect(me.courses.wed.scores[grp]?.creative ?? null).toBeNull();
    // 重新開始是這台自己的事，不算有人改過資料
    expect(await b.core.drain()).toEqual([]);
  });
});

describe('下載的檔案', () => {
  const text = Buffer.from('這個殼以！'.repeat(20_000) + Array.from({ length: 50_000 }, (_, i) => (i * 7919) % 977).join(','));
  it('自己寫的解壓縮和 zlib 一樣（舊的 iPhone 用）', () => {
    for (const level of [0, 1, 9]) {
      for (const src of [text, Buffer.from('a'), Buffer.alloc(0)]) {
        expect(Buffer.compare(Buffer.from(inflateGzip(gzipSync(src, { level }), src.length)), src)).toBe(0);
      }
    }
  });
  it('包成 .wasm 再取出來是同一份，而且是合法的 .wasm', () => {
    for (const n of [0, 100, 5000, text.length]) {
      const box = wasmBox(text.subarray(0, n));
      expect(WebAssembly.validate(new Uint8Array(box))).toBe(true);
      expect(Buffer.compare(Buffer.from(unboxWasm(box)), text.subarray(0, n))).toBe(0);
    }
    for (const n of [1, 2, 3, 200_000]) {
      expect(Buffer.compare(Buffer.from(fromBase64(Buffer.from(text.subarray(0, n).toString('base64')))), text.subarray(0, n))).toBe(0);
    }
  });
});

describe('跨裝置同步', { timeout: 90_000 }, () => {
  async function pair() {
    const store = createFakeStore();
    const [a, b] = [await device(), await device()];
    const [ca, cb] = [store.client(), store.client()];
    a.sync.connect(ca.db);
    b.sync.connect(cb.db);
    await until(() => a.sync.status() === 'on' && b.sync.status() === 'on', '連上');
    return { store, a, b, ca, cb };
  }
  /** 隨便改一點東西，讓第一份資料推出去、兩邊變成同一份 */
  async function settle({ a, b }: { a: Device; b: Device }) {
    await a.call('lab_invest', { token: await a.login('許家豪', '0101'), course: 'wed', grp: (await orderOf(a))[0], amount: 100000 });
    await until(() => b.replaced() === 1, 'B 換成 A 的那一份');
    await converged(a, b);
  }

  it('只是打開來看的裝置不推資料', async () => {
    const { store, a, b } = await pair();
    await a.call('lab_state');
    await b.call('lab_admin_overview', { pw: PW });
    await new Promise((r) => setTimeout(r, 200));
    expect(store.docs.size).toBe(0);
  });

  it('投資、評分、互評草稿與送出、盤況，兩邊互相看得到', async () => {
    const { a, b } = await pair();
    const order = await orderOf(a);
    const [g3, g4] = [order[2], order[3]];
    // A：學生投資 → B 看得到金額
    const s1 = await a.login('王小明', '0101');
    await a.call('lab_invest', { token: s1, course: 'wed', grp: g3, amount: 500000 });
    await converged(a, b);
    expect(await total(b, g3)).toBe(await total(a, g3));

    // B：業師評分 → A 的助教後台看得到
    const m = await b.login('業師A', '1001');
    for (const [item, value] of [['creative', 91], ['visual', 82], ['experience', 73]] as const) {
      await b.call('lab_judge_save', { token: m, course: 'wed', grp: g3, item, value });
    }
    await until(async () => {
      const sc = await a.call('lab_admin_scoring', { pw: PW });
      return (sc.courses.wed.groups as J[]).find((g) => g.group === g3)!.cells['業師A']?.total === 91 * 0.3 + 82 * 0.3 + 73 * 0.4;
    }, 'A 看到業師A 的分數');

    // A：互評草稿 → B 用同一個人登入看得到；B 送出 → A 看得到
    const form = async (d: Device, token: string) => {
      const c = ((await d.call('lab_peer', { token })).courses as J[]).find((x) => x.course === 'wed')!;
      return c as J;
    };
    const mine = await form(a, s1);
    const draft: J = { scores: {}, notes: {}, role: '負責介面', thanks: '謝謝大家' };
    for (const x of mine.members as J[]) {
      draft.scores[x.name] = [5, 4, 3];
      if (!x.self) draft.notes[x.name] = '很可靠';
    }
    await a.call('lab_peer_draft', { token: s1, course: 'wed', form: draft });
    const s1b = await b.login('王小明', '0101');
    await until(async () => (await form(b, s1b)).draft?.role === '負責介面', 'B 看到草稿');
    expect(await b.call('lab_peer_submit', { token: s1b, course: 'wed', form: draft })).not.toHaveProperty('error');
    await until(async () => (await form(a, s1)).submittedAt !== null, 'A 看到送出');
    expect((await form(a, s1)).submitted.role).toBe('負責介面');

    // B：填道具擺位 → A 看得到是誰填的
    const place = async (d: Device, token: string) => ((await d.call('lab_placement', { token })).courses as J[]).find((x) => x.course === 'thu')!.saved as J | null;
    await b.call('lab_placement_save', { token: s1b, course: 'thu', form: { code: null, lines: [], place: '台前', own: '', note: '' }, base: 0 });
    await until(async () => (await place(a, s1))?.place === '台前', 'A 看到擺位');
    expect((await place(a, s1))!.by).toBe('王小明');

    // A：下一組上台、進暗盤、封盤 → B 的盤況一起變，暗盤時看不到金額
    await a.call('lab_admin_present', { pw: PW, course: 'wed', grp: g4 });
    await until(async () => (await b.call('lab_state')).courses.wed.presenting?.group === g4, 'B 看到換組');
    await a.call('lab_admin_phase', { pw: PW, course: 'wed', action: 'dark' });
    await until(async () => (await b.call('lab_state')).courses.wed.phase === 'dark', 'B 進暗盤');
    expect(await total(b, g3)).toBeNull();
    const points = ((await b.call('lab_history')).wed as J[]).length;
    await b.call('lab_invest', { token: s1b, course: 'wed', grp: g4, amount: 200000 });
    expect(((await b.call('lab_history')).wed as J[]).length).toBe(points);
    await converged(a, b);
    await b.call('lab_admin_phase', { pw: PW, course: 'wed', action: 'close' });
    await until(async () => (await a.call('lab_state')).courses.wed.phase === 'closed', 'A 封盤');
    await converged(a, b);
  });

  it('改同一格：最後改的留下來，兩邊一致', async () => {
    const { a, b } = await pair();
    await settle({ a, b });
    const grp = (await orderOf(a))[1];
    const [ta, tb] = [await a.login('業師B', '1002'), await b.login('業師B', '1002')];
    const rate = (d: Device, token: string, value: number) => d.call('lab_judge_save', { token, course: 'wed', grp, item: 'visual', value });
    await Promise.all([rate(a, ta, 60), rate(b, tb, 70)]);
    await Promise.all([rate(a, ta, 61), rate(b, tb, 71)]);
    await new Promise((r) => setTimeout(r, 5));
    await rate(b, tb, 72);
    await converged(a, b);
    expect((await a.call('lab_judge', { token: ta })).courses.wed.scores[grp].visual).toBe(72);
  });

  it('連上之前先操作的內容不會不見；晚來的裝置拿到完整的一份', async () => {
    const store = createFakeStore();
    const a = await device();
    const grp = (await orderOf(a))[2];
    const ta = await a.login('王小明', '0101');
    await a.call('lab_invest', { token: ta, course: 'wed', grp, amount: 100000 });
    a.sync.connect(store.client().db);
    await until(() => store.docs.size > 0, 'A 推出第一份');

    const b = await device();
    const tb = await b.login('許家豪', '0101');
    await b.call('lab_invest', { token: tb, course: 'wed', grp, amount: 200000 });
    b.sync.connect(store.client().db);
    await until(() => b.replaced() === 1, 'B 換成 A 的那一份');
    await converged(a, b);
    // B 原本的登入還有效，兩個人的投資都在
    expect((await b.call('lab_me', { token: tb })).courses.wed.alloc[grp]).toBe(200000);
    expect((await a.call('lab_me', { token: ta })).courses.wed.alloc[grp]).toBe(100000);
    const c = await device();
    c.sync.connect(store.client().db);
    await until(() => c.replaced() === 1, 'C 換成同一份');
    await converged(a, c);
  });

  it('切換情境：另一台整份換過去，之後照樣同步；推的份數不多', async () => {
    const { store, a, b } = await pair();
    await settle({ a, b });
    const tb = await b.login('業師D', '1004');
    const before = store.writes();
    expect(await a.call('lab_admin_test_scene', { pw: PW, scene: 'award' })).not.toHaveProperty('error');
    await until(async () => (await b.call('lab_state')).active === 'thu', 'B 換情境');
    await converged(a, b);
    expect(store.writes() - before).toBeLessThan(12);
    // 已封盤：頒獎時兩邊看到一樣的結果
    expect((await b.call('lab_admin_results', { pw: PW, course: 'thu' })).results).toEqual((await a.call('lab_admin_results', { pw: PW, course: 'thu' })).results);
    expect((await b.call('lab_me', { token: tb })).role).toBe('mentor');
    await b.call('lab_admin_test_scene', { pw: PW, scene: 'peer' });
    await until(async () => (await a.call('lab_state')).courses.thu.phase === 'pending', 'A 換回互評情境');
    await converged(a, b);
  });

  it('別台裝置放了很久的那一輪不接；最近有人在用的才接', async () => {
    const store = createFakeStore();
    const a = await device();
    a.sync.connect(store.client().db);
    await a.call('lab_admin_test_scene', { pw: PW, scene: 'award' });
    await until(() => [...store.docs.keys()].some((k) => k.endsWith('/a/now') || /demo\/[^/]+$/.test(k)), 'A 推出去');
    a.sync.stop();
    // 十分鐘後打開：跟著 A
    const b = await device({ now: () => Date.now() + STALE_MS / 2 });
    b.sync.connect(store.client().db);
    await b.sync.settled;
    expect(b.sync.adopted()).toBe(true);
    expect(b.sync.scene()).toBe('award');
    b.sync.stop();
    // 隔天打開：自己的新情境，而且操作後別人跟著這一份
    const late = () => Date.now() + 10 * STALE_MS;
    const c = await device({ now: late });
    c.sync.connect(store.client().db);
    await c.sync.settled;
    expect(c.sync.adopted()).toBe(false);
    expect(c.replaced()).toBe(0);
    expect((await c.call('lab_state')).courses.wed.phase).toBe('open');
    const grp = (await orderOf(c))[2];
    await c.call('lab_invest', { token: await c.login('王小明', '0101'), course: 'wed', grp, amount: 300000 });
    const d = await device({ now: late });
    d.sync.connect(store.client().db);
    await until(() => d.sync.adopted(), 'D 跟著 C');
    await converged(c, d);
    expect(d.sync.scene()).toBe('live');
  });

  it('斷線時照樣能用，恢復後補送；重新打開後接著同步', async () => {
    const { store, a, b, ca } = await pair();
    await settle({ a, b });
    const grp = (await orderOf(a))[2];
    const ta = await a.login('王小明', '0101');
    ca.offline();
    await a.call('lab_invest', { token: ta, course: 'wed', grp, amount: 700000 });
    await new Promise((r) => setTimeout(r, 100));
    // 沒連上就關掉網頁，再打開：存起來的狀態接著送
    const saved = { schema: a.core.schema, tables: await a.core.dump(true) };
    const state = JSON.parse(JSON.stringify(a.sync.state())) as SyncState;
    a.sync.stop();
    const tb = await b.login('許家豪', '0101');
    await b.call('lab_invest', { token: tb, course: 'wed', grp, amount: 50000 });
    const a2 = await device({ saved, state });
    a2.sync.connect(store.client().db);
    await converged(a2, b);
    expect((await b.call('lab_state')).courses.wed.groups.find((g: J) => g.id === grp).total).toBe(await total(a2, grp));
    expect((await a2.call('lab_me', { token: ta })).courses.wed.alloc[grp]).toBe(700000);
    expect(a2.replaced()).toBe(0);
  });

  it('只能看不能改的人：收得到別人的變動，自己的留在這台', async () => {
    const { a, b, cb } = await pair();
    cb.setReadonly();
    const grp = (await orderOf(a))[2];
    const ta = await a.login('王小明', '0101');
    await a.call('lab_invest', { token: ta, course: 'wed', grp, amount: 100000 });
    await until(() => b.replaced() === 1, 'B 收到');
    const tb = await b.login('許家豪', '0101');
    await b.call('lab_invest', { token: tb, course: 'wed', grp, amount: 200000 });
    await until(() => b.sync.status() === 'readonly', '判斷成只能看');
    await a.call('lab_invest', { token: ta, course: 'wed', grp, amount: 900000 });
    await until(async () => (await b.pg.query<{ amount: number }>(`select amount from lab.alloc where course = 'wed' and name_key = '王小明' and grp = $1`, [grp])).rows[0]?.amount === 900000, 'B 還是收得到');
  });
});
