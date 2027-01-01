// 投資規則測試共用的伺服器與小工具：用 PGlite 跑真正的 supabase/*.sql，透過和 Supabase 相同的 RPC 網址（/rest/v1/rpc/…）呼叫。
// 測試檔分成好幾個（api*.test.ts）平行跑，每個檔案有自己的資料庫。
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { createApp } from '../server/app.ts';
import { openDb, type Db } from '../server/db.ts';
import type { AdminOverview, HistoryPoint, Lot, MeState, PublicState, Results, Role, RosterEntry } from '../shared/types.ts';

export const W = 10_000;
export const STUDENT_PW = '0101';
/** 登入後的憑證，依「伺服器｜姓名」快取 */
const tokens = new Map<string, string>();
// 管理員密碼可以是中文
export const PW = '測試老師';

// 甲同時修兩堂課，且兩堂課組別不同
export const ROSTER: RosterEntry[] = [
  { name: '甲', course: 'wed', group: '第1組' },
  { name: '乙', course: 'wed', group: '第2組' },
  { name: '丙', course: 'wed', group: '第3組' },
  { name: '甲', course: 'thu', group: '第2組' },
  { name: '丁', course: 'thu', group: '第1組' },
  { name: '戊', course: 'thu', group: '第3組' },
];

export let db: Db;
export let server: Server;
export let base = '';

export async function startServer(d: Db): Promise<{ server: Server; base: string }> {
  const s = createApp(d, { staticDir: null });
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return { server: s, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
}

/** 在測試檔最上面呼叫一次：開伺服器，每個測試從乾淨的資料開始 */
export function useInvestServer() {
  beforeAll(async () => {
    db = await openDb({ dataDir: null, adminPassword: PW });
    ({ server, base } = await startServer(db));
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await db.close();
  });
  beforeEach(() => reset());
}

/** 每個測試從乾淨的資料開始 */
export async function reset(opts: { darkMs?: number; roster?: RosterEntry[] } = {}) {
  await db.pg.exec(`
    truncate lab.alloc, lab.lot, lab.presence, lab.history, lab.roster, lab.session, lab.admin_guard,
      lab.judge, lab.score, lab.score_log, lab.peer_form, lab.peer_item, lab.peer_adjust, lab.material, lab.extra_grade, lab.placement, lab.placement_log restart identity;
    delete from lab.account a;
    truncate lab.group_info;
    truncate lab.slide restart identity;
    insert into lab.slide (pos, kind, title, subtitle, body) values
      (1, 'title', '業師總結', '期末提報「這個殼以！」', ''), (2, 'recap', '數字回顧', '', ''), (3, 'text', '謝謝大家', 'TNDA · Next D', '');
    update lab.course set phase = 'pending', opened_at = null, dark_at = null, dark_ends_at = null,
      closed_at = null, dark_history_id = null, closed_from = null, dark_left_ms = null, results = null, revealed = false,
      presenting = null, presenting_at = null, presented = '{}'::jsonb, angel = '[]'::jsonb, angel_revealed = false, god_revealed = false, envelopes = '{}'::jsonb, angel_confirmed_at = null, present_order = '[]'::jsonb;
    -- 活動當天才跑測試也一樣：第一組上台固定在 10 天後（未開盤時先上來填互評不算到場）
    update lab.event set wed_start = now() + interval '10 days', thu_start = now() + interval '10 days 2 hours', official_at = null, test_mode = false, placement_open = true, placement_close_at = null;
    update lab.config set active = 'wed', stage_mode = 'market', stage_step = 0, version = version + 1;
  `);
  await db.pg.query('update lab.config set dark_ms = $1 where id = 1', [opts.darkMs ?? 60_000]);
  await db.pg.query(
    `insert into lab.roster (course, name_key, name, grp)
     select e ->> 'course', lab.name_key(e ->> 'name'), lab.norm_name(e ->> 'name'), e ->> 'group'
     from jsonb_array_elements($1::jsonb) e`,
    [JSON.stringify(opts.roster ?? ROSTER)],
  );
  // 測試用：每位學生的密碼都是 0101
  await db.pg.exec(`select lab.ensure_student_accounts();
    select lab.set_password(a.name_key, '${STUDENT_PW}') from lab.account a where a.role = 'student';`);
  tokens.clear();
}

export async function call<T = Record<string, unknown>>(fn: string, args: Record<string, unknown> = {}, at = base): Promise<T> {
  const res = await fetch(`${at}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}
/** 助教先建好的帳號（老師、助理、來賓、業師）：回傳登入憑證 */
export async function account(name: string, role: Role = 'guest', password = '7777'): Promise<string> {
  const r = await call<{ ok: boolean; errors: string[] }>('lab_admin_account_save', { pw: PW, entries: [{ name, role, password }], apply: true });
  expect(r.errors).toEqual([]);
  return (await call<{ token: string }>('lab_login', { name, password })).token;
}
export type Err = { error?: string; message?: string };
export const state = (at = base) => call<PublicState>('lab_state', {}, at);
/** 用姓名＋密碼登入，回傳憑證；登入失敗回傳錯誤 */
export async function login(name: string, at = base, password = STUDENT_PW): Promise<{ token?: string } & Err> {
  const k = `${at}|${name}`;
  const cached = tokens.get(k);
  if (cached) return { token: cached };
  const r = await call<{ token?: string; me?: MeState } & Err>('lab_login', { name, password }, at);
  if (r.token) tokens.set(k, r.token);
  return r;
}
export const me = async (name: string, at = base) => {
  const l = await login(name, at);
  if (!l.token) return l as MeState & Err;
  return call<MeState & Err>('lab_me', { token: l.token }, at);
};
/** 頒獎揭曉某一場（測試結算時直接公開，頒獎流程另外測） */
export async function reveal(course: string) {
  await db.pg.query('update lab.course set revealed = true, god_revealed = true where course = $1', [course]);
  await db.pg.exec('update lab.config set version = version + 1 where id = 1');
}
export const invest = async (name: string, grp: string, amount: number, course = 'wed') => {
  const l = await login(name);
  if (!l.token) return l as MeState & Err;
  return call<MeState & Err>('lab_invest', { token: l.token, course, grp, amount });
};
export const phase = (course: string, action: string, at = base) =>
  call<AdminOverview & Err>('lab_admin_phase', { pw: PW, course, action }, at);
export const adminResults = (course: string) => call<Results>('lab_admin_results', { pw: PW, course });
export const history = () => call<Record<string, HistoryPoint[]>>('lab_history', {});
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const present = (course: string, grp: string | null) => call<AdminOverview & Err>('lab_admin_present', { pw: PW, course, grp });
/** 測試用：讓某組「已經開始報告 elapsedMs 毫秒」（null = 沒有組在報告） */
export async function presentAt(grp: string | null, elapsedMs: number, course = 'wed') {
  await db.pg.query(
    `update lab.course set presenting = $2::text,
       presenting_at = case when $2::text is null then null else now() - make_interval(secs => $3::double precision / 1000) end
     where course = $1`,
    [course, grp, elapsedMs],
  );
}
/** 資料庫裡每個人的每一筆投資（給 TypeScript 參考實作比對） */
export async function lotsByName(course = 'wed'): Promise<Record<string, Lot[]>> {
  const { rows } = await db.pg.query<{ name: string; grp: string; amount: string; weight: string; delay_ms: string }>(
    `select r.name, l.grp, l.amount, l.weight, l.delay_ms from lab.lot l
     join lab.roster r on r.course = l.course and r.name_key = l.name_key where l.course = $1 order by l.id`,
    [course],
  );
  const out: Record<string, Lot[]> = {};
  for (const r of rows) (out[r.name] ??= []).push({ group: r.grp, amount: Number(r.amount), weight: Number(r.weight), delayMs: Number(r.delay_ms) });
  return out;
}
/** 所有要後台權限的函式（第一個參數是 pw） */
export async function adminFunctions(): Promise<{ name: string; args: string[] }[]> {
  const { rows } = await db.pg.query<{ name: string; args: string[] }>(
    `select p.proname as name, p.proargnames as args from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.proname like 'lab\\_%' and 'pw' = any (p.proargnames) order by 1`,
  );
  return rows;
}
