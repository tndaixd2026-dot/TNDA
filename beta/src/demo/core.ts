// 示範版的後端：在 PGlite（瀏覽器裡的 Postgres）執行和正式站同一份 SQL，並模擬 PostgREST 的具名參數呼叫（同 server/db.ts）。
// 這個檔案不碰 DOM：平常跑在 Worker 裡，Worker 開不起來時在主執行緒跑，測試時在 Node 跑。
import type { PGlite } from '@electric-sql/pglite';
import schemaSql from '../../supabase/schema.sql?raw';
import scoreSql from '../../supabase/score.sql?raw';
import seedSql from '../../supabase/test-seed.sql?raw';
import { ADMIN_PASSWORD } from './constants.ts';
import demoSql from './demo.sql?raw';

type Json = Record<string, unknown>;

/** 哪一列：id 是「表名-主鍵的雜湊」 */
export interface RowRef {
  id: string;
  t: string;
  k: Json;
}
/** 一列的內容；r 是 null 表示已經刪掉 */
export interface Row extends RowRef {
  r: Json | null;
}
/** 整份資料：表名 → 欄位名稱＋每一列的值（欄位名稱只寫一次，檔案小很多） */
export type Tables = Record<string, { c: string[]; r: unknown[][] }>;

export interface RpcReply {
  status: number;
  /** JSON 字串 */
  body: string;
  /** 這次呼叫有改到要同步的資料 */
  dirty: boolean;
  /** 這次呼叫切換了情境（整份資料換掉） */
  reset: boolean;
}

export interface CoreInit {
  /** 0～4095，這次打開網頁的裝置編號 */
  dev: number;
  /** 沒有上次的資料時，從哪個情境開始 */
  scene: string;
  /** 上次存在這台裝置的資料；SQL 換過版本就不用它 */
  saved: { schema: string; tables: Tables } | null;
  /** 上次的情境已經過了：留著帳號和登入狀態，照這個情境重新開始 */
  restart?: string;
}

export interface Core {
  schema: string;
  /** 有用上次存的資料 */
  restored: boolean;
  rpc(fn: string, args: Json): Promise<RpcReply>;
  /** 取走累積的變動 */
  drain(): Promise<RowRef[]>;
  read(refs: RowRef[]): Promise<Row[]>;
  apply(rows: Row[]): Promise<void>;
  dump(local: boolean): Promise<Tables>;
  restore(tables: Tables): Promise<void>;
  /** 重新開始一個情境（時間從現在算起），登入狀態留著 */
  restart(scene: string): Promise<void>;
}

function hash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x1000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b + c, 0x85ebca6b) ^ (b >>> 13);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** SQL 的版本：不同版本的資料不互相混用 */
export const SCHEMA = hash([schemaSql, scoreSql, seedSql, demoSql].join('\n'));

function pack(data: Record<string, Json[]>): Tables {
  const out: Tables = {};
  for (const t of Object.keys(data)) {
    const c = data[t].length ? Object.keys(data[t][0]) : [];
    out[t] = { c, r: data[t].map((row) => c.map((k) => row[k])) };
  }
  return out;
}
function unpack(tables: Tables): Record<string, Json[]> {
  const out: Record<string, Json[]> = {};
  for (const t of Object.keys(tables)) {
    const { c, r } = tables[t];
    out[t] = r.map((row) => {
      const o: Json = {};
      c.forEach((k, i) => (o[k] = row[i]));
      return o;
    });
  }
  return out;
}

export async function openCore(pg: PGlite, init: CoreInit): Promise<Core> {
  await pg.exec(`${schemaSql}\n${scoreSql}`);
  await pg.query('select lab.set_admin_password($1)', [ADMIN_PASSWORD]);
  await pg.exec(seedSql);
  await pg.exec(demoSql);
  await pg.query('update demo.self set dev = $1 where id = 1', [init.dev]);

  const sig = new Map<string, { args: string[]; types: string[] }>();
  const { rows } = await pg.query<{ name: string; args: string[] | null; types: string[] }>(
    `select p.proname as name, p.proargnames as args,
            array(select format_type(t, null) from unnest(p.proargtypes::oid[]) t) as types
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'lab\\_%'`,
  );
  for (const r of rows) sig.set(r.name, { args: r.args ?? [], types: r.types });

  async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
    const res = await pg.query<{ r: T }>(sql, params);
    return res.rows[0].r;
  }
  async function restore(tables: Tables) {
    await pg.query('select demo.restore($1::jsonb)', [JSON.stringify(unpack(tables))]);
  }
  /** 切換情境會動到上千列：不一列一列記，改成整份重來 */
  async function muted<T>(job: () => Promise<T>): Promise<T> {
    await pg.exec(`select set_config('demo.mute', 'on', false)`);
    try {
      return await job();
    } finally {
      await pg.exec(`select set_config('demo.mute', 'off', false)`);
    }
  }
  const play = (scene: string) => muted(() => pg.query('select lab.test_scene($1)', [scene])).then(() => pg.exec('delete from demo.outbox where true')).then(() => undefined);

  let restored = false;
  if (init.saved && init.saved.schema === SCHEMA) {
    try {
      await restore(init.saved.tables);
      restored = true;
    } catch {
      // 存的資料壞了：重新開始
    }
  }
  if (!restored) await play(init.scene);
  else if (init.restart) await play(init.restart);

  // PGlite 只有一條連線：所有動作排隊，一個做完再做下一個
  let tail: Promise<unknown> = Promise.resolve();
  function queued<T>(job: () => Promise<T>): Promise<T> {
    const next = tail.then(job, job);
    tail = next.catch(() => undefined);
    return next;
  }

  async function rpc(fn: string, args: Json): Promise<RpcReply> {
    const fail = (status: number, message: string): RpcReply => ({ status, body: JSON.stringify({ message }), dirty: false, reset: false });
    const s = sig.get(fn);
    if (!s) return fail(404, `找不到函式 ${fn}`);
    const parts: string[] = [];
    const values: unknown[] = [];
    for (const key of Object.keys(args)) {
      const i = s.args.indexOf(key);
      if (i < 0) return fail(404, `函式 ${fn} 沒有參數 ${key}`);
      const v = args[key];
      values.push(v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
      parts.push(`${key} => $${values.length}::${s.types[i]}`);
    }
    const scene = fn === 'lab_admin_test_scene';
    const call = () => one<string | null>(`select public.${fn}(${parts.join(', ')})::text as r`, values);
    try {
      const body = (await (scene ? muted(call) : call())) ?? 'null';
      const reset = scene && !('error' in (JSON.parse(body) as Json));
      const dirty = await one<boolean>('select exists (select 1 from demo.outbox) as r');
      return { status: 200, body, dirty, reset };
    } catch (err) {
      // 有 SQL 錯誤代碼＝規則或參數不對；沒有＝資料庫本身壞了（例如記憶體不夠），要重開
      if ((err as { code?: unknown }).code === undefined) throw err;
      return fail(400, (err as Error).message);
    }
  }

  return {
    schema: SCHEMA,
    restored,
    rpc: (fn, args) => queued(() => rpc(fn, args)),
    drain: () => queued(() => one<RowRef[]>('select demo.drain() as r')),
    read: (refs) => queued(() => (refs.length ? one<Row[]>('select demo.read_rows($1::jsonb) as r', [JSON.stringify(refs)]) : Promise.resolve([]))),
    apply: (list) =>
      queued(async () => {
        if (list.length) await pg.query('select demo.apply_rows($1::jsonb)', [JSON.stringify(list)]);
      }),
    dump: (local) => queued(async () => pack(await one<Record<string, Json[]>>('select demo.dump($1) as r', [local]))),
    restore: (tables) => queued(() => restore(tables)),
    restart: (scene) => queued(() => play(scene)),
  };
}
