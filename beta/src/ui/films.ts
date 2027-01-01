// 得獎影片：場控選一次，整支存進這台電腦的瀏覽器（IndexedDB）。不上傳、播放時不靠網路，
// 也看不出哪一組得獎（全部的組都先存好）。測試版和正式版在同一個網域，存一次兩邊都能用。
import { useEffect, useState } from 'preact/hooks';

export interface Film {
  /** shared/films.ts：wed-3、thu-7 */
  key: string;
  name: string;
  size: number;
  seconds: number;
  file: Blob;
}

const DB = 'tnda-films';

function openDb(): Promise<IDBDatabase> {
  return new Promise((ok, no) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('films', { keyPath: 'key' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
}

async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((ok, no) => {
      const tx = db.transaction('films', mode);
      const req = work(tx.objectStore('films'));
      tx.oncomplete = () => ok(req.result);
      tx.onabort = () => no(tx.error ?? req.error);
    });
  } finally {
    db.close();
  }
}

export const channel = (name: string): BroadcastChannel | null => (typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(name));

/** 告訴這台電腦上開著的每個視窗：影片換了 */
function changed() {
  const ch = channel(DB);
  ch?.postMessage('changed');
  ch?.close();
}

/** 先確認這個瀏覽器播得出來，順便量長度 */
function probe(file: Blob): Promise<number> {
  return new Promise((ok, no) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    const end = (fn: () => void) => {
      clearTimeout(timer);
      v.onloadedmetadata = v.onerror = null;
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(url);
      fn();
    };
    const bad = () => end(() => no(new Error('unplayable')));
    const timer = setTimeout(bad, 15_000);
    v.preload = 'metadata';
    v.muted = true;
    v.onloadedmetadata = () => {
      const seconds = v.duration;
      if (v.videoWidth > 0 && seconds > 0) end(() => ok(Number.isFinite(seconds) ? seconds : 0));
      else bad();
    };
    v.onerror = bad;
    v.src = url;
  });
}

/** 存一支；已經有的換成新的 */
export async function saveFilm(key: string, file: File): Promise<void> {
  const seconds = await probe(file);
  await run('readwrite', (s) => s.put({ key, name: file.name, size: file.size, seconds, file } satisfies Film));
  // 請瀏覽器空間不夠時也不要自己清掉
  void navigator.storage?.persist?.().catch(() => undefined);
  changed();
}

export async function clearFilms(): Promise<void> {
  await run('readwrite', (s) => s.clear());
  changed();
}

/** 這台電腦存了哪些影片；還在讀是 null，不能存的瀏覽器是空的 */
export function useFilms(): Map<string, Film> | null {
  const [films, setFilms] = useState<Map<string, Film> | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      run<Film[]>('readonly', (s) => s.getAll()).then(
        (list) => alive && setFilms(new Map(list.map((f) => [f.key, f]))),
        () => alive && setFilms(new Map()),
      );
    void load();
    const ch = channel(DB);
    if (ch) ch.onmessage = () => void load();
    return () => {
      alive = false;
      ch?.close();
    };
  }, []);
  return films;
}
