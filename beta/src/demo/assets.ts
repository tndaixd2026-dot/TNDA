// 下載資料庫檔案，回報真的進度；下載過的存在這台裝置，下次不用再下載。檔案清單由 vite-plugin.ts 在建置時填入。
//   wasm：壓縮後包成合法的 .wasm（預設；發佈的地方只收認得的檔案類型，也不會再壓縮一次）
//   raw ：原本的 .wasm／.data
//   text：壓縮後 base64 存成 .txt（連 .wasm 都不收時用）
import type { PgFiles } from './boot-pg.ts';
import { gunzip } from './inflate.ts';
import { loadFile, saveFile } from './persist.ts';

export interface DemoFile {
  /** 相對於 index.html 的路徑 */
  url: string;
  /** 要下載多大（用來算進度） */
  size: number;
  /** 解開後多大 */
  raw: number;
  enc: 'wasm' | 'raw' | 'text';
}
declare const __DEMO_FILES__: Record<keyof PgFiles, DemoFile>;

export interface Progress {
  loaded: number;
  total: number;
  /** 網路停住或斷掉，正在重試 */
  retrying: boolean;
}

/** 這麼久沒有收到新資料就放棄這次連線，重新下載 */
const STALL_MS = 12_000;
const RETRY_WAIT_MS = [300, 1500, 4000];

const running = new Set<AbortController>();
const byUser = new WeakSet<AbortController>();
/** 「再試一次」：中斷目前的連線，馬上重新下載 */
export function restartDownloads() {
  for (const c of [...running]) {
    byUser.add(c);
    c.abort();
  }
}

async function fetchOnce(file: DemoFile, fresh: boolean, onBytes: (n: number) => void, ctrl: AbortController): Promise<Uint8Array> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctrl.abort(), STALL_MS);
  };
  alive();
  try {
    // 檔名帶內容雜湊，瀏覽器已經有的就直接用；重試時一定重新下載
    const res = await fetch(new URL(file.url, document.baseURI).href, { signal: ctrl.signal, cache: fresh ? 'reload' : 'force-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!res.body) {
      const all = new Uint8Array(await res.arrayBuffer());
      if (all.length !== file.size) throw new Error('檔案沒有下載完');
      onBytes(all.length);
      return all;
    }
    const out = new Uint8Array(file.size);
    const reader = res.body.getReader();
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      alive();
      if (got + value.length > file.size) throw new Error('檔案大小不對');
      out.set(value, got);
      got += value.length;
      onBytes(value.length);
    }
    if (got !== file.size) throw new Error('檔案沒有下載完');
    return out;
  } finally {
    clearTimeout(timer);
  }
}

async function download(file: DemoFile, onBytes: (n: number) => void, onRetry: (on: boolean) => void): Promise<Uint8Array> {
  for (let attempt = 0; ; attempt++) {
    const ctrl = new AbortController();
    running.add(ctrl);
    let got = 0;
    try {
      return await fetchOnce(
        file,
        attempt > 0,
        (n) => {
          if (got === 0) onRetry(false);
          got += n;
          onBytes(n);
        },
        ctrl,
      );
    } catch (err) {
      onBytes(-got);
      onRetry(true);
      const stopped = ctrl.signal.aborted;
      if (byUser.has(ctrl)) attempt = 0;
      if (attempt >= RETRY_WAIT_MS.length) throw stopped ? new Error('下載到一半沒有回應') : err;
      // 停住或按了「再試一次」：馬上重來；其他錯誤等一下再試
      if (!stopped) await new Promise((r) => setTimeout(r, RETRY_WAIT_MS[attempt]));
    } finally {
      running.delete(ctrl);
    }
  }
}

/** base64（ASCII 位元組）→ 原本的內容。分段解，避免一次產生很長的字串 */
export function fromBase64(src: Uint8Array): Uint8Array {
  const dec = new TextDecoder();
  const STEP = 4 * 65536;
  const pad = src[src.length - 1] === 61 ? (src[src.length - 2] === 61 ? 2 : 1) : 0;
  const out = new Uint8Array((src.length / 4) * 3 - pad);
  let at = 0;
  for (let i = 0; i < src.length; i += STEP) {
    const bin = atob(dec.decode(src.subarray(i, i + STEP)));
    for (let j = 0; j < bin.length; j++) out[at++] = bin.charCodeAt(j);
  }
  return out;
}

/** 從包成 .wasm 的檔案取出內容（見 vite-plugin.ts 的 wasmBox） */
export function unboxWasm(src: Uint8Array): Uint8Array {
  let at = 9; // 檔頭 8 個位元組＋區段編號
  while (src[at++] & 0x80); // 區段長度（LEB128）
  return src.subarray(at + 1 + src[at]); // 區段名稱
}

async function decode(file: DemoFile, bytes: Uint8Array): Promise<ArrayBuffer> {
  if (file.enc === 'raw') return bytes.buffer as ArrayBuffer;
  const out = await gunzip(file.enc === 'text' ? fromBase64(bytes) : unboxWasm(bytes), file.raw);
  if (out.length !== file.raw) throw new Error('解壓縮後大小不對');
  return out.buffer as ArrayBuffer;
}

export async function loadFiles(onProgress: (p: Progress) => void): Promise<PgFiles> {
  const names = Object.keys(__DEMO_FILES__) as (keyof PgFiles)[];
  const urls = names.map((k) => __DEMO_FILES__[k].url);
  const total = names.reduce((n, k) => n + __DEMO_FILES__[k].size, 0);
  const retrying = new Set<string>();
  let loaded = 0;
  const report = () => onProgress({ loaded, total, retrying: retrying.size > 0 });
  const parts = await Promise.all(
    names.map(async (k) => {
      const file = __DEMO_FILES__[k];
      const have = await loadFile(file.url);
      if (have?.length === file.size) {
        const out = await decode(file, have).catch(() => null);
        if (out) {
          loaded += file.size;
          report();
          return out;
        }
      }
      report();
      const bytes = await download(
        file,
        (n) => {
          loaded += n;
          report();
        },
        (on) => {
          if (on) retrying.add(k);
          else retrying.delete(k);
          report();
        },
      );
      void saveFile(file.url, bytes, urls);
      return decode(file, bytes);
    }),
  );
  return Object.fromEntries(names.map((k, i) => [k, parts[i]])) as unknown as PgFiles;
}
