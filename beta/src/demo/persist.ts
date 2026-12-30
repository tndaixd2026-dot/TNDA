// 存在這台裝置的東西（IndexedDB）。不能用（私密瀏覽、沙盒）就只留在記憶體，其他都照常。
//   狀態：整份資料，重新整理後接著用。每個分頁各存一份，兩個分頁不會互相蓋掉
//   檔案：下載過的資料庫檔案，下次打開不用再下載
import type { Tables } from './core.ts';
import type { SyncState } from './sync.ts';

export interface Saved {
  schema: string;
  /** 最後一次有人操作的時間（放著不動不算） */
  usedAt: number;
  tables: Tables;
  sync: SyncState | null;
}

const STATE_DB = 'tnda-demo';
const FILE_DB = 'tnda-demo-files';
const STORE = 'kv';
const PREFIX = 'state:';
const KEEP = 4;
const WAIT_MS = 3000;

function open(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // 有些瀏覽器會一直不回應：等太久就當作不能用
    const timer = setTimeout(() => reject(new Error('timeout')), WAIT_MS);
    const req = indexedDB.open(name, 1);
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

/** 在一個交易裡做完，回傳 job 設定的結果 */
async function run<T>(name: string, mode: IDBTransactionMode, job: (s: IDBObjectStore, done: (v: T) => void) => void): Promise<T | undefined> {
  const db = await open(name);
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      let result: T | undefined;
      job(tx.objectStore(STORE), (v) => (result = v));
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// ---------- 分頁編號 ----------

const TAB_KEY = 'demo.tab';
let tab: Promise<string> | null = null;
/** 這個分頁的編號：重新整理後不變。用「複製分頁」開出來的會拿到新的編號 */
function tabId(): Promise<string> {
  tab ??= (async () => {
    const fresh = () => {
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      sessionStorage.setItem(TAB_KEY, id);
      return id;
    };
    const id = sessionStorage.getItem(TAB_KEY) || fresh();
    /** 占住編號直到分頁關掉；已經有別的分頁在用就回傳 false */
    const claim = (name: string) =>
      new Promise<boolean>((resolve) => {
        if (typeof navigator === 'undefined' || !navigator.locks) return resolve(true);
        navigator.locks
          .request(`tnda-demo:${name}`, { ifAvailable: true }, (lock) => {
            resolve(!!lock);
            return lock ? new Promise<void>(() => undefined) : undefined;
          })
          .catch(() => resolve(true));
      });
    if (await claim(id)) return id;
    copyFrom = id;
    const next = fresh();
    void claim(next);
    return next;
  })();
  return tab;
}
let copyFrom: string | null = null;

// ---------- 狀態 ----------

const valid = (v: Saved | undefined): v is Saved => !!v && typeof v.schema === 'string' && typeof v.usedAt === 'number' && !!v.tables;

/** 這個分頁上次的資料；第一次開的分頁就接著最近用過的那一份 */
export async function loadSaved(): Promise<Saved | null> {
  try {
    const id = await tabId();
    const all = new Map<string, Saved>();
    await run<void>(STATE_DB, 'readonly', (s) => {
      s.openCursor().onsuccess = (e) => {
        const c = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (!c) return;
        if (String(c.key).startsWith(PREFIX) && valid(c.value as Saved)) all.set(String(c.key).slice(PREFIX.length), c.value as Saved);
        c.continue();
      };
    });
    return all.get(id) ?? all.get(copyFrom ?? '') ?? [...all.values()].sort((a, b) => b.usedAt - a.usedAt)[0] ?? null;
  } catch {
    return null;
  }
}

/** 存不進去回傳 false（之後就不用再試） */
export async function save(state: Saved): Promise<boolean> {
  try {
    const mine = PREFIX + (await tabId());
    await run<void>(STATE_DB, 'readwrite', (s) => {
      s.put(state, mine);
      // 分頁關掉後留下的：只留最近幾份
      const seen: [key: string, at: number][] = [];
      s.openCursor().onsuccess = (e) => {
        const c = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
        if (c) {
          if (c.key !== mine) seen.push([String(c.key), Number((c.value as Saved).usedAt) || 0]);
          c.continue();
        } else for (const [key] of seen.sort((a, b) => b[1] - a[1]).slice(KEEP - 1)) s.delete(key);
      };
    });
    return true;
  } catch {
    return false;
  }
}

// ---------- 檔案 ----------

/** 下載過的檔案；沒有就是 null。檔名帶內容雜湊，所以名字一樣內容就一樣 */
export async function loadFile(url: string): Promise<Uint8Array | null> {
  try {
    const v = await run<unknown>(FILE_DB, 'readonly', (s, done) => {
      const req = s.get(url);
      req.onsuccess = () => done(req.result);
    });
    return v instanceof Uint8Array ? v : null;
  } catch {
    return null;
  }
}

/** 存起來，順便刪掉舊版的檔案 */
export async function saveFile(url: string, bytes: Uint8Array, keep: string[]): Promise<void> {
  try {
    await run<void>(FILE_DB, 'readwrite', (s) => {
      s.put(bytes, url);
      const req = s.getAllKeys();
      req.onsuccess = () => req.result.forEach((k) => !keep.includes(String(k)) && s.delete(k));
    });
  } catch {
    // 空間不夠或不能用：下次再下載就好
  }
}

/** 存起來的檔案可能壞了：全部丟掉，下次重新下載 */
export async function clearFiles(): Promise<void> {
  try {
    await run<void>(FILE_DB, 'readwrite', (s) => void s.clear());
  } catch {
    // 不能用就算了
  }
}
