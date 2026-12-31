// 跨裝置同步：把資料庫裡有變動的列送到共用的文件庫，也把別台裝置送來的列套用進來。
//
// 文件（<版本> 是 SQL 的版本，不同版本的網頁不會互相混到）：
//   demo/<版本>                     目前這一輪：{id, v, dev, auto, scene, parts}
//   demo/<版本>/a/now               這一輪最近一次有人操作：{id, at}，最多一分鐘寫一次
//   demo/<版本>/p<輪>/<0,1,2…>      這一輪開始時的整份資料（JSON 切段）
//   demo/<版本>/e<輪>/<表-雜湊>     之後改過的每一列：{t, k, r, v, dev}；r 是 null 表示刪掉
//
// 規則：
// - 切換情境（或一次改很多列）＝開新的一輪，推一份整份資料；其他裝置換成那一份。
// - 每一列以時間 v 比較，新的贏；一樣就比裝置編號。同一份文件一次只寫一筆。
// - 只是打開來看、沒有改過任何東西的裝置不會推資料。
// - 文件庫裡那一輪超過 STALE_MS 沒有人操作：場景裡的時間都過了，不接它，用自己剛開始的這一輪。
import type { Row, RowRef, Tables } from './core.ts';

// ---------- 共用文件庫（claude.use('db') 用到的部分） ----------

export interface DocSnap {
  id: string;
  exists: boolean;
  data(): Record<string, unknown> | undefined;
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
}
export interface QuerySnap {
  docs: DocSnap[];
  docChanges(): { type: 'added' | 'modified' | 'removed'; doc: DocSnap }[];
  metadata: { fromCache: boolean; hasPendingWrites: boolean };
}
export interface DocRef {
  get(): Promise<DocSnap>;
  set(data: Record<string, unknown>): Promise<void>;
  delete(): Promise<void>;
  onSnapshot(next: (s: DocSnap) => void, error?: (e: { code: string }) => void): () => void;
}
export interface ColRef {
  get(): Promise<QuerySnap>;
  onSnapshot(next: (s: QuerySnap) => void, error?: (e: { code: string }) => void): () => void;
}
export interface SharedDb {
  doc(path: string): DocRef;
  collection(path: string): ColRef;
}

// ---------- 狀態 ----------

export interface SyncEngine {
  drain(): Promise<RowRef[]>;
  read(refs: RowRef[]): Promise<Row[]>;
  apply(rows: Row[]): Promise<void>;
  dump(local: boolean): Promise<Tables>;
  restore(tables: Tables): Promise<void>;
}

/** 一輪：從一份整份資料開始，之後疊上每一列的變動 */
interface Round {
  id: string;
  v: number;
  dev: string;
  /** 打開網頁時自動產生的（不是有人按了切換情境） */
  auto: boolean;
  published: boolean;
  parts: number;
  /** 哪一個情境 */
  scene: string;
}
type Stamp = [v: number, dev: string];

/** 可以存下來、下次打開接著用的部分 */
export interface SyncState {
  round: Round;
  clock: number;
  ver: Record<string, Stamp>;
  pending: Record<string, RowRef>;
  mine: Record<string, RowRef>;
}

export type SyncStatus = 'wait' | 'on' | 'readonly' | 'off';

export interface SyncOptions {
  engine: SyncEngine;
  schema: string;
  /** 這次打開網頁的裝置編號（文字） */
  dev: string;
  state?: SyncState | null;
  /** 沒有 state 時，這台裝置剛開始的是哪個情境 */
  scene?: string;
  /** 收到變動後等多久一起送 */
  flushMs?: number;
  now?: () => number;
  onStatus?: (s: SyncStatus) => void;
  /** 換成別台裝置的整份資料之後 */
  onReplaced?: () => void;
  /** 有套用到別台裝置的變動之後 */
  onApplied?: () => void;
}

/** 這麼久沒有人操作，就當作上一次的情境已經過了 */
export const STALE_MS = 20 * 60_000;

const PART_CHARS = 60_000; // 中文一個字最多 3 bytes，一份文件上限 256 KiB
const MAX_ROW_BYTES = 230_000;
const BULK_ROWS = 150;
const WRITERS = 4;
const CLEAN_DELAY_MS = 20_000;
const BEAT_MS = 60_000;
/** 等不到文件庫確認「全部收完了」（資料太多、網路不穩）時，最多等這麼久就開始推 */
const ROWS_WAIT_MS = 10_000;
/** 圖片太大放不進一份文件時，只送其他欄位（別台裝置會看到沒有圖的版本） */
const IMAGE_COLUMNS = ['cover', 'image'];
/** 這些錯誤再試也不會成功 */
const DEAD = new Set(['revoked', 'not_granted', 'capability_disabled', 'capability_removed', 'quota_exceeded']);

const newer = (a: Stamp, b: Stamp | undefined) => !b || a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
const same = (a: Stamp, b: Stamp | undefined) => !!b && a[0] === b[0] && a[1] === b[1];
const codeOf = (err: unknown) => String((err as { code?: unknown } | null)?.code ?? 'unavailable');

export function createSync(opts: SyncOptions) {
  const { engine, dev } = opts;
  const now = opts.now ?? Date.now;
  const flushMs = opts.flushMs ?? 200;
  const newId = () => `${now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;

  function fresh(scene: string): Round {
    return { id: newId(), v: 0, dev, auto: true, published: false, parts: 0, scene };
  }

  let db: SharedDb | null = null;
  let round: Round = opts.state?.round ?? fresh(opts.scene ?? 'live');
  let clock = opts.state?.clock ?? 0;
  let ver: Record<string, Stamp> = opts.state?.ver ?? {};
  let pending: Record<string, RowRef> = opts.state?.pending ?? {};
  let mine: Record<string, RowRef> = opts.state?.mine ?? {};

  /** 已經知道文件庫裡目前是哪一輪 */
  let ready = false;
  /** 這一輪別人改過的列都收到了：在這之前不推，免得舊的蓋掉新的 */
  let rowsReady = false;
  let stopped = false;
  let refused = 0;
  let failures = 0;
  let flushing = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let adoptSeq = 0;
  let unsubMeta: (() => void) | null = null;
  let unsubRows: (() => void) | null = null;
  let status: SyncStatus = 'wait';
  /** 沒有接的舊一輪：自己推出去之後順便清掉 */
  let ignored: Round | null = null;
  let lastMeta: DocSnap | null = null;
  let beatAt = 0;
  let adopted = false;
  let settle = () => {};
  const settled = new Promise<void>((resolve) => (settle = resolve));

  const root = `demo/${opts.schema}`;
  const rowsPath = (id: string) => `${root}/e${id}`;
  const partsPath = (id: string) => `${root}/p${id}`;
  const beatPath = `${root}/a/now`;
  const tick = () => (clock = Math.max(now(), clock + 1));
  function setStatus(s: SyncStatus) {
    if (s === status) return;
    status = s;
    if (s === 'off') settle();
    opts.onStatus?.(s);
  }

  function schedule(ms = flushMs) {
    if (!db || stopped || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, ms);
  }

  // ---------- 自己的變動 ----------

  /** 資料庫有變動時呼叫 */
  async function local(): Promise<void> {
    const refs = await engine.drain();
    if (refs.length === 0) return;
    if (refs.length > BULK_ROWS) return startRound();
    const v = tick();
    for (const ref of refs) {
      ver[ref.id] = [v, dev];
      pending[ref.id] = ref;
      mine[ref.id] = ref;
    }
    schedule();
  }

  /** 換成另一輪：之前記的變動都屬於上一輪，不用了 */
  function begin(next: Round) {
    round = next;
    adoptSeq++;
    ver = {};
    pending = {};
    mine = {};
    unsubRows?.();
    unsubRows = null;
  }

  /** 切換情境（或一次改很多列）之後呼叫：開新的一輪 */
  function startRound(scene = round.scene) {
    const old = round;
    begin({ ...fresh(scene), v: tick(), auto: false });
    if (old.published) clean(old);
    schedule();
  }

  /** 這台裝置自己重新開始（上一次的情境過了）：不推出去；別台裝置還有人在用就接它的 */
  function restarted(scene: string) {
    begin(fresh(scene));
    ready = false;
    rowsReady = false;
    if (lastMeta) onMeta(lastMeta);
  }

  /** 有人在操作：讓晚一點打開的裝置知道這一輪還有人在用 */
  function beat() {
    if (!db || stopped || !round.published || status === 'readonly' || now() - beatAt < BEAT_MS) return;
    beatAt = now();
    db.doc(beatPath)
      .set({ id: round.id, at: now() })
      .catch(() => undefined);
  }

  /** 文件庫裡那一輪最近一次有人操作的時間；問不到就用那一輪開始的時間 */
  async function usedAt(r: Round): Promise<number> {
    try {
      const d = (await db!.doc(beatPath).get()).data();
      if (d && d.id === r.id && typeof d.at === 'number') return Math.max(r.v, d.at);
    } catch {
      // 問不到
    }
    return r.v;
  }
  /** 別台裝置還在用目前這一輪嗎（放著一陣子再回來時問） */
  async function busy(): Promise<boolean> {
    return !!db && !stopped && round.published && now() - (await usedAt(round)) < STALE_MS;
  }

  async function flush(): Promise<void> {
    if (flushing) {
      again = true;
      return;
    }
    if (!db || stopped || !ready || status === 'readonly') return;
    flushing = true;
    try {
      if (!round.published) {
        // 只是打開來看的裝置不推
        if (!round.auto || Object.keys(pending).length > 0) await publish();
      }
      if (round.published && rowsReady) await pushRows();
      failures = 0;
    } catch (err) {
      const code = codeOf(err);
      if (DEAD.has(code)) stop();
      else if (code === 'invalid_argument') {
        // 只能看不能寫的人：繼續收別人的變動，自己的改動只留在這台裝置
        if (++refused >= 3) setStatus('readonly');
        else schedule(1000);
      } else {
        failures++;
        schedule(Math.min(30_000, 1000 * 2 ** failures) * (0.7 + Math.random() * 0.6));
      }
    } finally {
      flushing = false;
      if (again) {
        again = false;
        schedule();
      }
    }
  }

  async function publish() {
    const target = round;
    const sent = { ...ver };
    const text = JSON.stringify(await engine.dump(false));
    const parts: string[] = [];
    for (let i = 0; i < text.length; i += PART_CHARS) parts.push(text.slice(i, i + PART_CHARS));
    for (let i = 0; i < parts.length; i++) {
      if (round !== target) return;
      await db!.doc(`${partsPath(target.id)}/${i}`).set({ s: parts[i] });
    }
    if (round !== target) return;
    target.parts = parts.length;
    if (target.auto) target.v = tick();
    await writeMeta(target);
    if (round !== target) return;
    target.published = true;
    rowsReady = true;
    beatAt = now();
    if (ignored) clean(ignored);
    ignored = null;
    // 整份資料裡已經有的變動不用再送一次
    for (const id of Object.keys(sent)) if (same(sent[id], ver[id])) delete pending[id];
    subscribeRows();
  }

  function writeMeta(r: Round) {
    return db!.doc(root).set({ id: r.id, v: r.v, dev: r.dev, auto: r.auto, scene: r.scene, parts: r.parts });
  }

  async function pushRows() {
    const target = round;
    const ids = Object.keys(pending);
    if (ids.length === 0) return;
    const stamps = ids.map((id) => ver[id]);
    const rows = new Map((await engine.read(ids.map((id) => pending[id]))).map((r) => [r.id, r]));
    let next = 0;
    async function writer() {
      while (next < ids.length) {
        const i = next++;
        const id = ids[i];
        const row = rows.get(id);
        const stamp = stamps[i];
        if (round !== target) return;
        if (row && stamp && pending[id]) {
          const body = shrink({ t: row.t, k: row.k, r: row.r, v: stamp[0], dev: stamp[1] });
          if (body) {
            await db!.doc(`${rowsPath(target.id)}/${id}`).set(body);
            refused = 0;
            if (status === 'wait') setStatus('on');
          }
        }
        if (round === target && same(stamp, ver[id])) delete pending[id];
      }
    }
    await Promise.all(Array.from({ length: Math.min(WRITERS, ids.length) }, writer));
    beat();
    if (Object.keys(pending).length > 0) again = true;
  }

  function shrink(body: { r: Record<string, unknown> | null } & Record<string, unknown>): Record<string, unknown> | null {
    const size = (x: unknown) => new Blob([JSON.stringify(x)]).size;
    if (!body.r || size(body) <= MAX_ROW_BYTES) return body;
    const r = { ...body.r };
    for (const c of IMAGE_COLUMNS) delete r[c];
    const small = { ...body, r };
    return size(small) <= MAX_ROW_BYTES ? small : null;
  }

  // ---------- 別台裝置的變動 ----------

  function subscribeRows() {
    unsubRows?.();
    unsubRows = null;
    if (!db || stopped) return;
    const target = round;
    if (!rowsReady) {
      setTimeout(() => {
        if (round !== target || rowsReady) return;
        rowsReady = true;
        schedule();
      }, ROWS_WAIT_MS);
    }
    unsubRows = db.collection(rowsPath(target.id)).onSnapshot(
      (snap) => {
        if (round !== target) return;
        void receive(snap);
      },
      (err) => {
        if (DEAD.has(err.code)) stop();
        else setTimeout(() => round === target && subscribeRows(), 5000);
      },
    );
  }

  async function receive(snap: QuerySnap) {
    const rows: Row[] = [];
    for (const ch of snap.docChanges()) {
      if (ch.type === 'removed') continue;
      const d = ch.doc.data();
      if (!d || typeof d.t !== 'string' || typeof d.v !== 'number' || typeof d.dev !== 'string' || !d.k || typeof d.k !== 'object') continue;
      const id = ch.doc.id;
      const stamp: Stamp = [d.v, d.dev];
      const ref: RowRef = { id, t: d.t, k: d.k as Record<string, unknown> };
      clock = Math.max(clock, d.v);
      if (newer(stamp, ver[id])) {
        ver[id] = stamp;
        delete pending[id];
        rows.push({ ...ref, r: (d.r as Record<string, unknown> | null) ?? null });
      } else if (!same(stamp, ver[id]) && !pending[id]) {
        // 文件庫裡被比較舊的蓋掉了：把自己手上比較新的再送一次
        pending[id] = ref;
      }
    }
    if (rows.length > 0) {
      await engine.apply(rows);
      opts.onApplied?.();
    }
    if (!snap.metadata.fromCache) rowsReady = true;
    if (Object.keys(pending).length > 0) schedule();
  }

  function onMeta(snap: DocSnap) {
    if (stopped || snap.metadata.fromCache) return;
    lastMeta = snap;
    if (status === 'wait') setStatus('on');
    const d = snap.exists ? snap.data() : undefined;
    if (!d || typeof d.id !== 'string' || typeof d.v !== 'number' || typeof d.dev !== 'string' || typeof d.parts !== 'number') {
      // 還沒有人推過：等自己有變動時再推
      keepOwn();
      return;
    }
    const scene = typeof d.scene === 'string' ? d.scene : 'live';
    const remote: Round = { id: d.id, v: d.v, dev: d.dev, auto: d.auto === true, published: true, parts: d.parts, scene };
    clock = Math.max(clock, remote.v);
    if (remote.id === round.id) {
      round.published = true;
      round.v = remote.v;
      round.parts = remote.parts;
      ready = true;
      if (!unsubRows) subscribeRows();
      schedule();
      settle();
    } else if (round.auto && !round.published) {
      void consider(remote);
    } else if (newer([remote.v, remote.dev], [round.v, round.dev])) {
      void adopt(remote);
    } else {
      // 自己這一輪比較新：還沒推的照常推；推過卻被蓋掉的，再寫一次
      if (round.published) writeMeta(round).catch(() => undefined);
      if (round.published && !unsubRows) subscribeRows();
      keepOwn();
    }
  }

  /** 用自己這一輪：可以推了 */
  function keepOwn() {
    ready = true;
    rowsReady = true;
    schedule();
    settle();
  }

  /** 這台裝置剛開始、還沒推過：別台那一輪最近有人用就接它，放很久了就不理它 */
  async function consider(remote: Round) {
    const seq = ++adoptSeq;
    const at = await usedAt(remote);
    if (seq !== adoptSeq || stopped) return;
    if (now() - at < STALE_MS) return adopt(remote);
    ignored = remote;
    keepOwn();
  }

  /** 換成別台裝置的那一輪 */
  async function adopt(remote: Round) {
    const seq = ++adoptSeq;
    let tables: Tables | null = null;
    for (let attempt = 0; attempt < 12 && !tables; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1500));
      if (seq !== adoptSeq || stopped) return;
      try {
        const parts = await Promise.all(Array.from({ length: remote.parts }, (_, i) => db!.doc(`${partsPath(remote.id)}/${i}`).get()));
        if (parts.every((p) => p.exists)) tables = JSON.parse(parts.map((p) => String(p.data()!.s)).join('')) as Tables;
      } catch {
        // 再試一次
      }
    }
    if (!tables) {
      // 那一份讀不完整（例如推到一半就關掉了）：用自己的
      if (seq === adoptSeq && !stopped && round.auto && !round.published) keepOwn();
      return;
    }
    // 連上之前就先操作過的內容帶過去（兩邊都是自動產生的一輪時才帶；有人按了切換情境就以那一份為準）
    const refs = Object.values(round.auto && (remote.auto || !round.published) ? { ...mine } : {});
    for (const ref of await engine.drain()) {
      ver[ref.id] = [tick(), dev];
      refs.push(ref);
    }
    const carry = await engine.read(refs);
    if (seq !== adoptSeq || stopped) return;
    await engine.restore(tables);
    await engine.apply(carry);
    if (seq !== adoptSeq || stopped) return;
    const old = ver;
    round = remote;
    adopted = true;
    ver = {};
    pending = {};
    mine = {};
    for (const { id, t, k } of carry) {
      ver[id] = old[id] ?? [tick(), dev];
      pending[id] = mine[id] = { id, t, k };
    }
    ready = true;
    rowsReady = false;
    subscribeRows();
    opts.onReplaced?.();
    schedule();
    settle();
  }

  /** 前一輪的文件用不到了：晚一點再慢慢刪，讓還在換的裝置有時間讀完 */
  function clean(old: Round) {
    setTimeout(async () => {
      if (!db || stopped) return;
      try {
        for (const path of [rowsPath(old.id), partsPath(old.id)]) {
          for (const d of (await db.collection(path).get()).docs) {
            if (stopped) return;
            await db.doc(`${path}/${d.id}`).delete();
          }
        }
      } catch {
        // 刪不掉沒關係，之後不會再讀到
      }
    }, CLEAN_DELAY_MS);
  }

  function stop() {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
    unsubMeta?.();
    unsubRows?.();
    unsubMeta = unsubRows = null;
    setStatus('off');
  }

  /** 文件庫可以用了（可能在打開網頁很久之後） */
  function connect(shared: SharedDb) {
    if (db || stopped) return;
    db = shared;
    const listen = () => {
      if (stopped) return;
      unsubMeta = db!.doc(root).onSnapshot(onMeta, (err) => {
        if (DEAD.has(err.code)) stop();
        else setTimeout(listen, 5000);
      });
    };
    listen();
  }

  return {
    connect,
    local,
    startRound,
    restarted,
    beat,
    busy,
    /** 知道要用哪一份資料了（接上別台裝置的、確定用自己的、或不能同步） */
    settled,
    /** 接過別台裝置的資料 */
    adopted: () => adopted,
    scene: () => round.scene,
    stop,
    /** 馬上送出（切到背景時） */
    flush,
    status: () => status,
    state: (): SyncState => ({ round: { ...round }, clock, ver: { ...ver }, pending: { ...pending }, mine: { ...mine } }),
  };
}
export type Sync = ReturnType<typeof createSync>;
