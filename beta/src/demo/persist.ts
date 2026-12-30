// 把整份資料存在這台裝置（IndexedDB），重新整理後接著用。不能用（私密瀏覽、沙盒）就只留在記憶體。
import type { Tables } from './core.ts';
import type { SyncState } from './sync.ts';

export interface Saved {
  schema: string;
  at: number;
  tables: Tables;
  sync: SyncState | null;
}

const DB = 'tnda-demo';
const STORE = 'kv';
const KEY = 'state';
const WAIT_MS = 3000;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // 有些瀏覽器會一直不回應：等太久就當作不能用
    const timer = setTimeout(() => reject(new Error('timeout')), WAIT_MS);
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      clearTimeout(timer);
      resolve(req.result);
    };
    req.onerror = () => {
      clearTimeout(timer);
      reject(req.error);
    };
  });
}

async function run<T>(mode: IDBTransactionMode, job: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = job(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function loadSaved(): Promise<Saved | null> {
  try {
    const v = (await run('readonly', (s) => s.get(KEY))) as Saved | undefined;
    return v && typeof v.schema === 'string' && v.tables ? v : null;
  } catch {
    return null;
  }
}

/** 存不進去回傳 false（之後就不用再試） */
export async function save(state: Saved): Promise<boolean> {
  try {
    await run('readwrite', (s) => s.put(state, KEY));
    return true;
  } catch {
    return false;
  }
}
