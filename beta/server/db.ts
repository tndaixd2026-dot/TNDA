// 本機版資料庫：用 PGlite（WebAssembly 版的 Postgres）執行和 Supabase 完全相同的 supabase/schema.sql，
// 並模擬 Supabase（PostgREST）的 RPC 呼叫方式。用於本機開發、自動化測試，以及現場備援（筆電＋熱點）。
import { PGlite } from '@electric-sql/pglite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RosterEntry } from '../shared/types.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sqlFile = (name: string) => readFileSync(join(root, 'supabase', name), 'utf8');
/** 投資（schema.sql）＋評分、互評（score.sql）：兩個檔案一定一起執行 */
export const SCHEMA_SQL = sqlFile('schema.sql') + '\n' + sqlFile('score.sql');
/** 測試版的假資料與情境（正式站不要執行） */
export const TEST_SEED_SQL = sqlFile('test-seed.sql');

export interface DbOptions {
  /** null = 只在記憶體（測試用） */
  dataDir: string | null;
  adminPassword: string;
  /** 暗盤長度；不給就用資料庫裡的設定（預設 5 分鐘） */
  darkMs?: number;
  /** 名單是空的時候放入的假資料 */
  seed?: RosterEntry[];
  /** 假名單學生的密碼（只在放入 seed 名單時設定） */
  seedPassword?: string;
  /** 假的業師帳號（密碼 TNDA） */
  seedMentors?: string[];
  /** 假的各組 slogan：「場次|組別」→ slogan */
  seedSlogans?: Record<string, string>;
  /** 測試版：放入假名單、假業師，並切到這個情境（peer／live／dark／award）；已經有名單就不動 */
  scene?: string;
  /** 假的出席紀錄：只在名單是空的、正在放入 seed 名單時一起放入 */
  seedAttendance?: { course: string; name: string; week: number; status: string }[];
}

export class RpcError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Signature {
  args: string[];
  types: string[];
}
export type SignatureRow = { name: string; args: string[] | null; types: string[] };
/** public.lab_* 函式的參數名稱與型別 */
export const SIGNATURE_SQL = `
  select p.proname as name, p.proargnames as args,
         array(select format_type(t, null) from unnest(p.proargtypes::oid[]) t) as types
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname like 'lab\\_%'`;

/** 呼叫的人（模仿 PostgREST 帶進資料庫的標頭；後台密碼錯太多次時，只鎖那個 IP） */
export interface RpcContext {
  ip?: string;
}
/** server/app.ts 需要的介面：PGlite（這個檔案）和真正的 Postgres（server/pg.ts）都符合 */
export interface RpcDb {
  rpc(fn: string, body: unknown, ctx?: RpcContext): Promise<unknown>;
  close(): Promise<void>;
}

/** 把 JSON 具名參數變成一次函式呼叫（和 PostgREST 一樣，依函式宣告的型別轉換） */
export function buildCall(signatures: Map<string, Signature>, fn: string, body: unknown): { sql: string; values: unknown[] } {
  const sig = signatures.get(fn);
  if (!sig) throw new RpcError(404, `找不到函式 ${fn}`);
  const params = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const parts: string[] = [];
  const values: unknown[] = [];
  for (const key of Object.keys(params)) {
    const idx = sig.args.indexOf(key);
    if (idx < 0) throw new RpcError(404, `函式 ${fn} 沒有參數 ${key}`);
    const type = sig.types[idx];
    const v = params[key];
    values.push(v === null || v === undefined ? null : type === 'jsonb' || typeof v === 'object' ? JSON.stringify(v) : String(v));
    parts.push(`${key} => $${values.length}::${type}`);
  }
  return { sql: `select public.${fn}(${parts.join(', ')}) as r`, values };
}

/** 資料庫裡 lab.client_ip() 讀的標頭 */
export const headersFor = (ctx: RpcContext) => JSON.stringify(ctx.ip ? { 'x-forwarded-for': ctx.ip } : {});

export type Db = Awaited<ReturnType<typeof openDb>>;

export async function openDb(opts: DbOptions) {
  if (opts.dataDir) mkdirSync(opts.dataDir, { recursive: true });
  const pg = opts.dataDir ? new PGlite(opts.dataDir) : new PGlite();
  await pg.waitReady;
  await pg.exec(SCHEMA_SQL);
  await pg.query('select lab.set_admin_password($1)', [opts.adminPassword]);
  if (opts.darkMs) await pg.query('update lab.config set dark_ms = $1 where id = 1', [opts.darkMs]);
  if (opts.scene) {
    await pg.exec(TEST_SEED_SQL);
    const { rows } = await pg.query<{ n: number }>('select count(*)::int as n from lab.roster');
    if (rows[0].n === 0) await pg.query('select lab.test_scene($1)', [opts.scene]);
  }
  if (opts.seed?.length) {
    const { rows } = await pg.query<{ n: number }>('select count(*)::int as n from lab.roster');
    if (rows[0].n === 0) {
      await pg.query(
        `insert into lab.roster (course, name_key, name, grp)
         select e ->> 'course', lab.name_key(e ->> 'name'), lab.norm_name(e ->> 'name'), e ->> 'group'
         from jsonb_array_elements($1::jsonb) e
         on conflict do nothing`,
        [JSON.stringify(opts.seed)],
      );
      await pg.query('select lab.ensure_student_accounts()');
      if (opts.seedPassword) {
        await pg.query(
          `select lab.set_password(a.name_key, $1) from lab.account a where a.role = 'student' and a.pw_hash is null`,
          [opts.seedPassword],
        );
      }
      for (const m of opts.seedMentors ?? []) {
        await pg.query(
          `insert into lab.account (name_key, name, role) values (lab.name_key($1), lab.norm_name($1), 'mentor') on conflict do nothing`,
          [m],
        );
        await pg.query(`select lab.set_password(lab.name_key($1), 'TNDA')`, [m]);
      }
      for (const [k, slogan] of Object.entries(opts.seedSlogans ?? {})) {
        const [course, grp] = k.split('|');
        await pg.query(
          `insert into lab.group_info (course, grp, slogan) values ($1, $2, $3) on conflict (course, grp) do update set slogan = excluded.slogan`,
          [course, grp, slogan],
        );
      }
      if (opts.seedAttendance?.length) {
        await pg.query(
          `insert into lab.attendance (course, name_key, week, status)
           select e ->> 'course', lab.name_key(e ->> 'name'), (e ->> 'week')::int, e ->> 'status'
           from jsonb_array_elements($1::jsonb) e
           on conflict do nothing`,
          [JSON.stringify(opts.seedAttendance)],
        );
      }
    }
  }

  // 讀出 public.lab_* 函式的參數，模擬 PostgREST 的具名參數呼叫
  const sigRows = await pg.query<SignatureRow>(SIGNATURE_SQL);
  const signatures = new Map<string, Signature>();
  for (const r of sigRows.rows) signatures.set(r.name, { args: r.args ?? [], types: r.types });

  async function rpc(fn: string, body: unknown, ctx: RpcContext = {}): Promise<unknown> {
    const { sql, values } = buildCall(signatures, fn, body);
    try {
      // 後台函式要知道是誰呼叫的（密碼鎖）；其他的省下這幾趟
      if (ctx.ip && signatures.get(fn)!.args.includes('pw')) {
        return await pg.transaction(async (tx) => {
          await tx.query(`select set_config('request.headers', $1, true)`, [headersFor(ctx)]);
          return (await tx.query<{ r: unknown }>(sql, values)).rows[0]?.r ?? null;
        });
      }
      const { rows } = await pg.query<{ r: unknown }>(sql, values);
      return rows[0]?.r ?? null;
    } catch (err) {
      throw new RpcError(400, (err as Error).message);
    }
  }

  return {
    rpc,
    pg,
    async close() {
      await pg.close();
    },
  };
}
