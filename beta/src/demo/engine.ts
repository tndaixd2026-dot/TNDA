// 示範版的「後端」入口：下載資料庫檔案 → 在 Worker 裡開起來 → 接手 api.ts 的 rpc()。
// 另外負責把資料存在這台裝置、和其他裝置同步、放太久時重新開始情境、資料庫停住時重開。
import type { PublicState } from '../../shared/types.ts';
import { loadFiles, restartDownloads, type Progress } from './assets.ts';
import { ADMIN_PASSWORD } from './constants.ts';
import type { Core, CoreInit, RpcReply } from './core.ts';
import { clearFiles, loadSaved, save } from './persist.ts';
import { createSync, STALE_MS, type SharedDb, type Sync, type SyncStatus } from './sync.ts';
import type { CoreMethod, WorkerCall, WorkerReply } from './worker.ts';
import DbWorker from './worker.ts?worker&inline';

const SCENE = 'live';
const SAVE_MS = 1200;
/** 打開時先等別台裝置的資料，最多等到開始載入後這麼久，免得畫面出來之後又整個換掉 */
const SETTLE_MS = 5000;
const SETTLE_MIN_MS = 1200;
/** 資料庫這麼多秒沒有任何回應就當作停住了（第一次開比較久） */
const DEAD_S = 15;
const INIT_S = 60;

declare global {
  interface Window {
    claude?: { use?: (name: string) => Promise<unknown> };
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 平台提供的功能；沒有就是 null（可能要等很久才知道） */
export async function capability<T>(name: string): Promise<T | null> {
  try {
    return ((await window.claude?.use?.(name)) as T | null | undefined) ?? null;
  } catch {
    return null;
  }
}

// ---------- 開資料庫 ----------

type Files = Awaited<ReturnType<typeof loadFiles>>;

/** 把 Worker 包成和 Core 一樣的介面。onDead：開好之後才停住（被系統關掉、記憶體不夠） */
async function openWorker(files: Files, init: CoreInit, onDead: () => void): Promise<Core> {
  const worker = new DbWorker();
  let seq = 0;
  let quiet = 0;
  let limit = INIT_S;
  let dead = false;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  // 數「這個頁面醒著的秒數」：手機切到背景時兩邊一起停，回來不會誤判
  const watch = setInterval(() => {
    if (waiting.size === 0) quiet = 0;
    else if (++quiet >= limit) die('資料庫沒有回應');
  }, 1000);
  function die(message: string) {
    if (dead) return;
    dead = true;
    clearInterval(watch);
    worker.terminate();
    for (const w of waiting.values()) w.reject(new Error(message));
    waiting.clear();
    if (limit === DEAD_S) onDead();
  }
  worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
    quiet = 0;
    const w = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.ok) w?.resolve(data.v);
    else {
      w?.reject(new Error(data.e));
      if (data.broken) die(data.e);
    }
  };
  worker.onerror = (e) => {
    e.preventDefault();
    die(e.message || 'Worker 開不起來');
  };
  const call = (m: CoreMethod | 'init', a: unknown[]) =>
    new Promise<unknown>((resolve, reject) => {
      if (dead) return reject(new Error('資料庫沒有回應'));
      const id = ++seq;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, m, a } as WorkerCall);
    });
  let info: { schema: string; restored: boolean };
  try {
    info = (await call('init', [files, init])) as typeof info;
  } catch (err) {
    die('資料庫開不起來');
    throw err;
  }
  limit = DEAD_S;
  const via =
    (m: CoreMethod) =>
    (...a: unknown[]) =>
      call(m, a);
  return {
    ...info,
    rpc: via('rpc'),
    drain: via('drain'),
    read: via('read'),
    apply: via('apply'),
    dump: via('dump'),
    restore: via('restore'),
    restart: via('restart'),
  } as Core;
}

let core: Core | null = null;
let sync: Sync | null = null;
let db: SharedDb | null = null;
let hooks: BootHooks;
let booting: Promise<void> | null = null;
let canSave = true;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** 最後一次有人按這個頁面的時間 */
let lastUsed = Date.now();
let deaths: number[] = [];

export interface BootHooks {
  onProgress: (p: Progress) => void;
  onDownloaded: () => void;
  onStatus: (s: SyncStatus) => void;
  /** 整份資料換掉了（別台裝置的、或重新開始） */
  onReplaced: () => void;
  /** 上一次的情境已經過了，自動重新開始 */
  onRestarted: (scene: string) => void;
  /** 資料庫一直停住，要重新載入整頁 */
  onDead: () => void;
}

export function boot(h: BootHooks): Promise<void> {
  hooks = h;
  booting ??= start().catch((err) => {
    booting = null;
    throw err;
  });
  return booting;
}
export { restartDownloads };

async function start() {
  const began = Date.now();
  // 一開始就問平台，不用等資料庫開好；沒有回應時可能要一分鐘以上才知道不能用
  const shared = capability<SharedDb>('db').then((v) => {
    db = v;
    if (v) sync?.connect(v);
    else hooks.onStatus('off');
  });
  const restarted = await openCore(true);
  // 切到背景（手機關螢幕、切 App）時先送出、先存好
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return void comeBack();
    void sync?.flush();
    void saveNow();
  });
  window.addEventListener('pagehide', () => void saveNow());
  for (const type of ['pointerdown', 'keydown'] as const) {
    window.addEventListener(
      type,
      () => {
        lastUsed = Date.now();
        sync?.beat();
      },
      { capture: true, passive: true },
    );
  }
  // 筆電睡著再醒來：頁面一直是「看得到」的，要自己發現時間跳過去了
  let last = Date.now();
  setInterval(() => {
    if (Date.now() - last > 60_000) void comeBack();
    last = Date.now();
  }, 10_000);

  const own = sync!;
  let settled = false;
  const known = shared.then(() => (db ? own.settled : undefined)).then(() => (settled = true));
  await Promise.race([known, sleep(Math.max(SETTLE_MIN_MS, SETTLE_MS - (Date.now() - began)))]);
  if (restarted && !(settled && db && own.adopted())) hooks.onRestarted(restarted);
}

/** 開資料庫、接上同步。回傳自動重新開始的情境（沒有就是 null） */
async function openCore(first: boolean): Promise<string | null> {
  const [files, saved] = await Promise.all([loadFiles(first ? hooks.onProgress : () => undefined), loadSaved()]);
  if (first) hooks.onDownloaded();
  // 放太久了：場景裡的時間都過了，同一個情境重新開始
  const stale = first && saved !== null && Date.now() - saved.usedAt > STALE_MS;
  const scene = saved?.sync?.round.scene ?? SCENE;
  const dev = Math.floor(Math.random() * 4096);
  const init: CoreInit = { dev, scene: SCENE, saved, restart: stale ? scene : undefined };
  let opened: Core;
  try {
    opened = await openWorker(files, init, () => void revive());
  } catch (err) {
    if (!first) throw err;
    console.warn('改在主執行緒開資料庫', err);
    try {
      const { bootCore } = await import('./boot-pg.ts');
      opened = await bootCore(files, init);
    } catch (again) {
      // 存在這台裝置的檔案可能壞了：按「再試一次」時重新下載
      await clearFiles();
      throw again;
    }
  }
  sync = createSync({
    engine: opened,
    schema: opened.schema,
    dev: `${dev.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    state: opened.restored && !stale ? saved?.sync : null,
    scene: opened.restored ? scene : SCENE,
    onStatus: hooks.onStatus,
    onApplied: () => saveSoon(),
    onReplaced: () => {
      saveSoon();
      hooks.onReplaced();
    },
  });
  if (db) sync.connect(db);
  if (stale || !opened.restored) forgetDrafts();
  await checkToken(opened);
  core = opened;
  void saveNow();
  return stale && opened.restored ? scene : null;
}

/** 資料庫停住了：從剛才存的資料重開一個。一直停住就請使用者重新載入 */
async function revive() {
  if (!core) return;
  core = null;
  sync?.stop();
  deaths = [...deaths.filter((t) => Date.now() - t < 60_000), Date.now()];
  if (deaths.length >= 3) return hooks.onDead();
  booting = openCore(false).then(() => undefined);
  booting.then(
    () => window.dispatchEvent(new Event('online')),
    () => hooks.onDead(),
  );
}

// ---------- 情境 ----------

/** 放著一陣子再回來：沒有別台裝置在用的話，同一個情境重新開始 */
let returning = false;
async function comeBack() {
  if (returning || !core || !sync || Date.now() - lastUsed < STALE_MS) return;
  returning = true;
  try {
    if (await Promise.race([sync.busy(), sleep(4000).then(() => false)])) return;
    const scene = sync.scene();
    await core.restart(scene);
    sync.restarted(scene);
    lastUsed = Date.now();
    forgetDrafts();
    saveSoon();
    hooks.onReplaced();
    hooks.onRestarted(scene);
  } catch {
    // 資料庫停住了：revive 會處理
  } finally {
    returning = false;
  }
}

/** 示範列的「重新開始」：所有同步中的裝置一起換 */
export async function restartScene(): Promise<void> {
  const res = await demoFetch('lab_admin_test_scene', { pw: ADMIN_PASSWORD, scene: sync?.scene() ?? SCENE });
  const body = (await res.json()) as { error?: string; message?: string };
  if (!res.ok || body.error) throw new Error(body.message ?? '沒有成功，請再試一次');
  forgetDrafts();
  hooks.onReplaced();
}
export const currentScene = () => sync?.scene() ?? SCENE;

/** 台上那一組的時間早就到了：這個情境看不到「進行中」的樣子了 */
export async function sceneIsOver(): Promise<boolean> {
  const s = (await (await demoFetch('lab_state', { since: null })).json()) as PublicState;
  const c = s.courses[s.active];
  return s.stage.mode === 'market' && c.phase === 'open' && c.presenting !== null && s.now - c.presenting.startedAt > 21 * 60_000;
}

/** 上一輪還沒送出去的草稿和分數，不要帶到新的情境 */
function forgetDrafts() {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i)!;
    if (/^lab\.(peer|scores|lost|admin\.angel)/.test(k)) localStorage.removeItem(k);
  }
  sessionStorage.removeItem('lab.admin.materials');
}
/** 存著的登入在這份資料裡不存在（換了版本、清掉過）：安靜地回到登入頁 */
async function checkToken(c: Core) {
  const token = localStorage.getItem('lab.token');
  if (!token) return;
  const res = await c.rpc('lab_me', { token });
  if (/"error":\s*"bad_session"/.test(res.body)) localStorage.removeItem('lab.token');
}

// ---------- 存在這台裝置 ----------

function saveSoon() {
  if (!canSave || saveTimer) return;
  saveTimer = setTimeout(() => void saveNow(), SAVE_MS);
}

let saving: Promise<void> = Promise.resolve();
function saveNow(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (!canSave || !core || !sync) return Promise.resolve();
  const c = core;
  const s = sync;
  saving = saving.then(async () => {
    try {
      const tables = await c.dump(true);
      canSave = await save({ schema: c.schema, usedAt: lastUsed, tables, sync: s.state() });
    } catch {
      // 下次有變動再存
    }
  });
  return saving;
}

// ---------- 給 api.ts 用 ----------

/** 和 fetch 一樣回傳 Response，api.ts 後面的處理（錯誤代碼、JSON）完全不用改 */
export async function demoFetch(fn: string, args: Record<string, unknown>): Promise<Response> {
  if (!core) await booting;
  if (!core) throw new Error('示範版還沒準備好');
  const reply: RpcReply = await core.rpc(fn, args);
  if (reply.reset) sync?.startRound(String(args.scene));
  else if (reply.dirty) void sync?.local();
  // 登入狀態不同步，但是要存下來。登入要等存好才算完成：不然馬上重新整理會被登出
  if (fn === 'lab_login') await Promise.race([saveNow(), sleep(1500)]);
  else if (reply.reset || reply.dirty || fn === 'lab_logout') saveSoon();
  return new Response(reply.body, { status: reply.status, headers: { 'content-type': 'application/json' } });
}

export type { Progress, SyncStatus };
