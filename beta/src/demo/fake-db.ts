// 測試用：放在記憶體裡的共用文件庫，行為照 claude.use('db') 的說明（非同步送達、整份覆蓋、每個監聽者自己的 docChanges）。
import type { DocSnap, QuerySnap, SharedDb } from './sync.ts';

export function createFakeStore(delay = 5) {
  const docs = new Map<string, string>();
  const watchers = new Set<() => void>();
  let writes = 0;
  const wait = () => new Promise<void>((r) => setTimeout(r, delay * Math.random()));
  const snapOf = (path: string): DocSnap => {
    const text = docs.get(path);
    return {
      id: path.split('/').pop()!,
      exists: text !== undefined,
      data: () => (text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>)),
      metadata: { fromCache: false, hasPendingWrites: false },
    };
  };
  const childrenOf = (path: string) => [...docs.keys()].filter((k) => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/')).sort();
  const touch = () => watchers.forEach((w) => w());

  /** 一台裝置的連線；offline() 之後讀寫都會失敗 */
  function client() {
    let online = true;
    let readonly = false;
    const guard = () => {
      if (!online) throw { code: 'unavailable', message: 'offline' };
    };
    const segments = (path: string) => {
      const parts = path.split('/');
      if (parts.some((s) => !/^[\w\-.~:@+]+$/.test(s))) throw new TypeError(`bad path ${path}`);
      return parts.length;
    };
    function listen(fire: () => void): () => void {
      let queued = false;
      const w = () => {
        if (queued) return;
        queued = true;
        void wait().then(() => {
          queued = false;
          if (watchers.has(w) && online) fire();
        });
      };
      watchers.add(w);
      w();
      return () => watchers.delete(w);
    }
    const db: SharedDb = {
      doc(path) {
        if (segments(path) % 2 !== 0) throw new TypeError(`not a document: ${path}`);
        return {
          async get() {
            await wait();
            guard();
            return snapOf(path);
          },
          async set(data) {
            await wait();
            guard();
            const text = JSON.stringify(data);
            if (readonly || Buffer.byteLength(text) > 256 * 1024) throw { code: 'invalid_argument', message: 'no' };
            writes++;
            docs.set(path, text);
            touch();
          },
          async delete() {
            await wait();
            guard();
            docs.delete(path);
            touch();
          },
          onSnapshot(next) {
            let last: string | undefined | null = null;
            return listen(() => {
              const text = docs.get(path);
              if (last !== null && text === last) return;
              last = text;
              next(snapOf(path));
            });
          },
        };
      },
      collection(path) {
        if (segments(path) % 2 !== 1) throw new TypeError(`not a collection: ${path}`);
        return {
          async get() {
            await wait();
            guard();
            const list = childrenOf(path).map(snapOf);
            return { docs: list, docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } };
          },
          onSnapshot(next) {
            const seen = new Map<string, string>();
            let first = true;
            return listen(() => {
              const changes: ReturnType<QuerySnap['docChanges']> = [];
              const keys = childrenOf(path);
              for (const k of keys) {
                const text = docs.get(k)!;
                if (seen.get(k) === text) continue;
                changes.push({ type: seen.has(k) ? 'modified' : 'added', doc: snapOf(k) });
                seen.set(k, text);
              }
              for (const k of [...seen.keys()]) {
                if (docs.has(k)) continue;
                seen.delete(k);
                changes.push({ type: 'removed', doc: snapOf(k) });
              }
              if (!first && changes.length === 0) return;
              first = false;
              next({ docs: keys.map(snapOf), docChanges: () => changes, metadata: { fromCache: false, hasPendingWrites: false } });
            });
          },
        };
      },
    };
    return {
      db,
      offline: () => (online = false),
      online: () => {
        online = true;
        touch();
      },
      setReadonly: () => (readonly = true),
    };
  }
  return { client, docs, writes: () => writes };
}
