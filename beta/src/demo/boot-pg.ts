// 用下載好的檔案開一個 PGlite（Worker 和主執行緒共用）。
import { PGlite } from '@electric-sql/pglite';
import { openCore, type Core, type CoreInit } from './core.ts';

export interface PgFiles {
  wasm: ArrayBuffer;
  data: ArrayBuffer;
  initdb: ArrayBuffer;
}

export async function bootCore(files: PgFiles, init: CoreInit): Promise<Core> {
  const [pgliteWasmModule, initdbWasmModule] = await Promise.all([WebAssembly.compile(files.wasm), WebAssembly.compile(files.initdb)]);
  const pg = new PGlite({ pgliteWasmModule, initdbWasmModule, fsBundle: new Blob([files.data]) });
  await pg.waitReady;
  return openCore(pg, init);
}
