// 真正的 Postgres 當資料庫（設定 DATABASE_URL 時由 server/main.ts 使用；壓力測試、上線前驗證）。
// 和 server/db.ts 一樣執行 supabase/*.sql，並模仿 Supabase 的 PostgREST：
// 每個請求一個交易、切成 anon 角色、帶上 request.headers，逾時也和 Supabase 的 anon 一樣是 3 秒。
import pg from 'pg';
import { buildCall, headersFor, RpcError, SCHEMA_SQL, SIGNATURE_SQL, TEST_SEED_SQL, type RpcContext, type RpcDb, type Signature, type SignatureRow } from './db.ts';

export interface PgOptions {
  url: string;
  adminPassword: string;
  /** 後台帳號：[名字, 密碼] */
  adminAccount?: [string, string];
  /** 暗盤長度；不給就用資料庫裡的設定 */
  darkMs?: number;
  /** 測試版：載入假資料的函式，名單是空的時候切到這個情境 */
  scene?: string;
  /** 連線池大小（Supabase 免費方案的 PostgREST 大約是 10） */
  poolSize?: number;
  /** 記下資料庫丟出的錯誤（鎖死、逾時…） */
  onError?: (fn: string, err: Error & { code?: string }) => void;
}

const ANON_TIMEOUT = '3s';
/** 同時開兩個伺服器時，SQL 檔一個一個執行 */
const SETUP_LOCK = 20270114;

/** Supabase 已經有這兩個角色；本機要先建立，SQL 檔裡的 grant 才會執行 */
async function ensureRoles(client: pg.ClientBase) {
  for (const role of ['anon', 'authenticated']) {
    const { rows } = await client.query('select 1 from pg_roles where rolname = $1', [role]);
    if (rows.length === 0) await client.query(`create role ${role} nologin noinherit`);
    await client.query(`grant ${role} to current_user`);
  }
}

export async function openPg(opts: PgOptions): Promise<RpcDb & { pool: pg.Pool }> {
  const pool = new pg.Pool({ connectionString: opts.url, max: opts.poolSize ?? 10 });
  // 閒置中的連線斷掉（資料庫重開）：連線池會自己重連，不要讓整個程式停掉
  pool.on('error', (err) => console.error('資料庫連線中斷', err.message));

  const signatures = new Map<string, Signature>();
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [SETUP_LOCK]);
    await ensureRoles(client);
    await client.query(SCHEMA_SQL);
    await client.query('select lab.set_admin_password($1)', [opts.adminPassword]);
    if (opts.adminAccount) await client.query('select lab.set_admin_account($1, $2)', opts.adminAccount);
    if (opts.darkMs) await client.query('update lab.config set dark_ms = $1 where id = 1', [opts.darkMs]);
    if (opts.scene) {
      await client.query(TEST_SEED_SQL);
      const { rows } = await client.query<{ n: number }>('select count(*)::int as n from lab.roster');
      if (rows[0].n === 0) await client.query('select lab.test_scene($1)', [opts.scene]);
    }
    const { rows } = await client.query<SignatureRow>(SIGNATURE_SQL);
    for (const r of rows) signatures.set(r.name, { args: r.args ?? [], types: r.types });
    await client.query('select pg_advisory_unlock($1)', [SETUP_LOCK]);
  } catch (err) {
    client.release(true);
    await pool.end();
    throw err;
  }
  client.release();

  async function rpc(fn: string, body: unknown, ctx: RpcContext = {}): Promise<unknown> {
    const { sql, values } = buildCall(signatures, fn, body);
    const headers = pg.escapeLiteral(headersFor(ctx));
    const conn = await pool.connect();
    let broken = false;
    try {
      await conn.query(
        `begin; set local role anon; set local statement_timeout = '${ANON_TIMEOUT}'; select set_config('request.headers', ${headers}, true)`,
      );
      const { rows } = await conn.query<{ r: unknown }>(sql, values);
      await conn.query('commit');
      return rows[0]?.r ?? null;
    } catch (err) {
      const e = err as Error & { code?: string };
      opts.onError?.(fn, e);
      try {
        await conn.query('rollback');
      } catch {
        broken = true;
      }
      // 鎖死（40）、資源不足（53）、逾時（57）、連線（08）是伺服器的問題，其他是呼叫方式錯
      throw new RpcError(/^(08|40|53|57)/.test(e.code ?? '') ? 500 : 400, e.message);
    } finally {
      conn.release(broken);
    }
  }

  return { rpc, pool, close: () => pool.end() };
}
