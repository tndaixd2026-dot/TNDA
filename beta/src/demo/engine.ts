// 示範版的「後端」入口：下載資料庫檔案 → 在 Worker 裡開起來 → 接手 api.ts 的 rpc()。
// 另外負責把資料存在這台裝置，以及（平台有提供時）和其他裝置同步。
import { loadFiles, type Progress } from './assets.ts';
import type { Core, CoreInit, RpcReply, RowRef } from './core.ts';
import { loadSaved, save } from './persist.ts';
import { createSync, type SharedDb, type Sync, type SyncStatus } from './sync.ts';
import type { CoreMethod, WorkerCall, WorkerReply } from './worker.ts';
import DbWorker from './worker.ts?worker&inline';

const SCENE = 'live';
const SAVE_MS = 1200;

declare global {
  interface Window {
    claude?: { use?: (name: string) => Promise<unknown> };
  }
}

/** 平台提供的功能；沒有就是 null（可能要等很久才知道） */
export async function capability<T>(name: string): Promise<T | null> {
  try {
    return ((await window.claude?.use?.(name)) as T | null | undefined) ?? null;
  } catch {
    return null;
  }
}

// ---------- 開資料庫 ----------

/** 把 Worker 包成和 Core 一樣的介面 */
async function openWorker(files: Parameters<typeof import('./boot-pg.ts').bootCore>[0], init: CoreInit): Promise<Core> {
  const worker = new DbWorker();
  let seq = 0;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
    const w = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.ok) w?.resolve(data.v);
    else w?.reject(new Error(data.e));
  };
  worker.onerror = (e) => {
    e.preventDefault();
    for (const w of waiting.values()) w.reject(new Error(e.message || 'Worker 開不起來'));
    waiting.clear();
  };
  const call = (m: CoreMethod | 'init', a: unknown[]) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ id, m, a } as WorkerCall);
    });
  try {
    const info = (await call('init', [files, init])) as { schema: string; restored: boolean };
    const via =
      (m: CoreMethod) =>
      (...a: unknown[]) =>
        call(m, a);
    return { ...info, rpc: via('rpc'), drain: via('drain'), read: via('read'), apply: via('apply'), dump: via('dump'), restore: via('restore') } as Core;
  } catch (err) {
    worker.terminate();
    throw err;
  }
}

let core: Core | null = null;
let sync: Sync | null = null;
let booting: Promise<void> | null = null;
let canSave = true;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

export interface BootHooks {
  onProgress: (p: Progress) => void;
  onDownloaded: () => void;
  onStatus: (s: SyncStatus) => void;
  /** 換成別台裝置的整份資料 */
  onReplaced: () => void;
}

export function boot(hooks: BootHooks): Promise<void> {
  booting ??= start(hooks).catch((err) => {
    booting = null;
    throw err;
  });
  return booting;
}

async function start(hooks: BootHooks) {
  const [files, saved] = await Promise.all([loadFiles(hooks.onProgress), loadSaved()]);
  hooks.onDownloaded();
  const dev = Math.floor(Math.random() * 4096);
  const init: CoreInit = { dev, scene: SCENE, saved };
  let opened: Core;
  try {
    opened = await openWorker(files, init);
  } catch (err) {
    console.warn('改在主執行緒開資料庫', err);
    const { bootCore } = await import('./boot-pg.ts');
    opened = await bootCore(files, init);
  }
  sync = createSync({
    engine: opened,
    schema: opened.schema,
    dev: `${dev.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    state: opened.restored ? saved?.sync : null,
    onStatus: hooks.onStatus,
    onApplied: () => saveSoon(),
    onReplaced: () => {
      saveSoon();
      hooks.onReplaced();
    },
  });
  core = opened;
  // 切到背景（手機關螢幕、切 App）時先送出、先存好
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    void sync?.flush();
    void saveNow();
  });
  window.addEventListener('pagehide', () => void saveNow());
  // 不等它：平台沒有回應時可能要一分鐘以上才知道不能用
  void capability<SharedDb>('db').then((db) => (db ? sync?.connect(db) : hooks.onStatus('off')));
}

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
      canSave = await save({ schema: c.schema, at: Date.now(), tables, sync: s.state() });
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
  if (reply.reset) sync?.startRound();
  else if (reply.dirty) void sync?.local();
  // 登入狀態不同步，但是要存下來（重新整理後不用再登入）
  if (reply.reset || reply.dirty || fn === 'lab_login') saveSoon();
  return new Response(reply.body, { status: reply.status, headers: { 'content-type': 'application/json' } });
}

export type { Progress, RowRef, SyncStatus };
