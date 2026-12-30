// 下載資料庫檔案，回報真的進度。檔案清單由 vite-plugin.ts 在建置時填入。
//   raw ：原本的 .wasm／.data
//   text：base64 存成 .txt（發佈的地方不收 .wasm、.data 時用）
//   gzip：壓縮後再 base64 存成 .txt（下載量最小；瀏覽器要支援 DecompressionStream）
import type { PgFiles } from './boot-pg.ts';

export interface DemoFile {
  /** 相對於 index.html 的路徑 */
  url: string;
  /** 檔案本身的大小（用來算進度） */
  size: number;
  enc: 'raw' | 'text' | 'gzip';
}
declare const __DEMO_FILES__: Record<keyof PgFiles, DemoFile>;

export interface Progress {
  loaded: number;
  total: number;
}

async function download(file: DemoFile, onBytes: (n: number) => void): Promise<Uint8Array> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    let got = 0;
    try {
      const res = await fetch(new URL(file.url, document.baseURI).href);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (!res.body) {
        const all = new Uint8Array(await res.arrayBuffer());
        onBytes(all.length);
        return all;
      }
      const out = new Uint8Array(file.size);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (got + value.length > file.size) throw new Error('檔案大小不對');
        out.set(value, got);
        got += value.length;
        onBytes(value.length);
      }
      if (got !== file.size) throw new Error('檔案沒有下載完');
      return out;
    } catch (err) {
      last = err;
      onBytes(-got);
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw last;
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

async function decode(file: DemoFile, bytes: Uint8Array): Promise<ArrayBuffer> {
  let out = bytes;
  if (file.enc !== 'raw') out = fromBase64(out);
  if (file.enc === 'gzip') {
    const stream = new Blob([out as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
  }
  return out.buffer as ArrayBuffer;
}

export async function loadFiles(onProgress: (p: Progress) => void): Promise<PgFiles> {
  const names = Object.keys(__DEMO_FILES__) as (keyof PgFiles)[];
  const total = names.reduce((n, k) => n + __DEMO_FILES__[k].size, 0);
  let loaded = 0;
  onProgress({ loaded, total });
  const parts = await Promise.all(
    names.map(async (k) => {
      const file = __DEMO_FILES__[k];
      return decode(
        file,
        await download(file, (n) => {
          loaded += n;
          onProgress({ loaded, total });
        }),
      );
    }),
  );
  return Object.fromEntries(names.map((k, i) => [k, parts[i]])) as unknown as PgFiles;
}
