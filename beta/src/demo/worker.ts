// 資料庫放在 Worker 裡跑，載入和查詢時畫面不會卡住。
import { bootCore, type PgFiles } from './boot-pg.ts';
import type { Core, CoreInit } from './core.ts';

export type CoreMethod = Exclude<keyof Core, 'schema' | 'restored'>;
export type WorkerCall = { id: number; m: 'init'; a: [PgFiles, CoreInit] } | { id: number; m: CoreMethod; a: unknown[] };
export type WorkerReply = { id: number; ok: true; v: unknown } | { id: number; ok: false; e: string; /** 不是 SQL 的錯誤：資料庫本身壞了，要重開 */ broken: boolean };

const scope = self as unknown as { onmessage: ((e: MessageEvent<WorkerCall>) => void) | null; postMessage(msg: WorkerReply): void };
let core: Core | null = null;

scope.onmessage = async ({ data }) => {
  try {
    if (data.m === 'init') {
      core = await bootCore(...data.a);
      scope.postMessage({ id: data.id, ok: true, v: { schema: core.schema, restored: core.restored } });
      return;
    }
    const fn = core![data.m] as (...a: unknown[]) => Promise<unknown>;
    scope.postMessage({ id: data.id, ok: true, v: await fn(...data.a) });
  } catch (err) {
    scope.postMessage({ id: data.id, ok: false, e: (err as Error)?.message ?? String(err), broken: (err as { code?: unknown } | null)?.code === undefined });
  }
};
