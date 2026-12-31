// 正式活動用的那一套（expo）：和測試版（lab）放在同一個資料庫，名單從投資網（invest）複製，三邊互不影響
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finalNames } from '../scripts/final-names.mjs';
import { SCHEMA_SQL } from '../server/db.ts';

const root = resolve(import.meta.dirname, '..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
const COPY = read('supabase/final-copy.sql');
let pg: PGlite;
const one = async <T,>(sql: string, args: unknown[] = []) => (await pg.query<{ r: T }>(sql, args)).rows[0]!.r;
/** 一整套資料表的內容，用來比對有沒有被動到 */
const dump = async (schema: string) => {
  const { rows } = await pg.query<{ t: string }>(`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relkind = 'r' order by 1`, [schema]);
  const out: Record<string, unknown> = {};
  for (const { t } of rows) out[t] = await one(`select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), '[]') as r from ${schema}.${t} x`);
  return out;
};

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec('create role anon; create role authenticated; create role service_role');
  await pg.exec(read('../invest/supabase/schema.sql'));
  await pg.exec(SCHEMA_SQL);
  await pg.exec(`
    insert into invest.roster (course, name_key, name, grp) values
      ('wed', '測試甲', '測試甲', '第一組：風箏'), ('thu', '測試甲', '測試甲', '第二組：積木'), ('wed', 'abby', 'Abby', '第二組：回音');
    select invest.ensure_student_accounts();
    select invest.set_password('測試甲', '0926');
    insert into invest.account (name_key, name, role) values ('某業師', '某業師', 'mentor');
    insert into invest.group_info (course, grp, slogan) values ('wed', '第一組：風箏', '飛起來'), ('wed', '第九組：沒有人', '不要帶過來');`);
}, 60_000);
afterAll(() => pg.close());

describe('正式版的資料庫', () => {
  it('名字全部換掉：不再出現 lab，也不會改到別的字', () => {
    expect(finalNames("lab.token lab_state 'lab' course_label lab_admin_labels slab.x lab-screen label")).toBe("expo.token expo_state 'expo' course_label expo_admin_labels slab.x expo-screen label");
    const sql = execFileSync('node', [resolve(root, 'scripts/final-sql.mjs')], { encoding: 'utf8', maxBuffer: 1e8 });
    expect(sql).toBe(finalNames(SCHEMA_SQL));
    expect(sql).not.toMatch(/(?<![A-Za-z0-9_])lab(?![A-Za-z0-9])/);
    expect(sql).not.toContain('test_scene');
  });

  it('建正式版不會動到測試版和投資網；權限和測試版一樣', async () => {
    const before = [await dump('lab'), await dump('invest')];
    await pg.exec(finalNames(SCHEMA_SQL));
    await pg.exec(COPY);
    expect([await dump('lab'), await dump('invest')]).toEqual(before);
    const fns = (prefix: string) => one<unknown[]>(
      `select jsonb_agg(jsonb_build_array(substr(p.proname, length($1) + 1), p.prosecdef, has_function_privilege('anon', p.oid, 'execute')) order by p.proname) as r
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and starts_with(p.proname, $1)`, [prefix]);
    const lab = await fns('lab_');
    expect(lab.length).toBeGreaterThan(40);
    expect(await fns('expo_')).toEqual(lab);
    expect(await one(`select has_schema_privilege('anon', 'expo', 'usage') as r`)).toBe(false);
    expect(await one(`select count(*)::int as r from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'expo' and c.relkind = 'r' and not c.relrowsecurity`)).toBe(0);
    expect(await one(`select count(*)::int as r from pg_proc p join pg_namespace n on n.oid = p.pronamespace where (n.nspname = 'expo' or p.proname like 'expo\\_%') and p.prosrc ~ '\\mlab[._]'`)).toBe(0);
  });

  it('學生用投資網的名字和密碼登入正式版，看得到自己的組；測試版沒有這個人', async () => {
    const res = await one<{ token: string; me: { role: string } }>(`select public.expo_login('測試甲', '0926') as r`);
    expect(res.me.role).toBe('student');
    const s = await one<{ courses: { group: string; stage: string }[] }>(`select public.expo_placement($1) as r`, [res.token]);
    expect(s.courses.map((c) => [c.group, c.stage])).toEqual([['第一組：風箏', 'vsai-1'], ['第二組：積木', 'cross-2']]);
    expect(await one(`select public.lab_login('測試甲', '0926') as r`)).toMatchObject({ error: expect.any(String) });
    expect(await one(`select public.expo_state() -> 'event' ->> 'test' as r`)).toBe('false');
    expect(await one(`select count(*)::int as r from expo.account a where a.role <> 'student'`)).toBe(0);
    expect(await one(`select jsonb_agg(g.slogan) as r from expo.group_info g`)).toEqual(['飛起來']);
  });

  it('再執行一次：加新的人，已經填的、改過的組別和密碼留著', async () => {
    const { token } = await one<{ token: string }>(`select public.expo_login('測試甲', '0926') as r`);
    await pg.query(`select public.expo_placement_save($1, 'wed', '{"code":null,"lines":[],"place":"放中間","own":"","note":""}'::jsonb, 0)`, [token]);
    await pg.exec(`
      select expo.set_password('測試甲', '1111'); select expo.set_password('abby', '2222');
      update expo.roster set grp = '第三組：換過來' where name_key = 'abby';
      insert into invest.roster (course, name_key, name, grp) values ('thu', '測試乙', '測試乙', '第二組：積木');`);
    await pg.exec(finalNames(SCHEMA_SQL));
    await pg.exec(COPY);
    expect(await one(`select public.expo_login('測試甲', '1111') as r`)).toMatchObject({ token: expect.any(String) });
    expect(await one(`select public.expo_login('Abby', '2222') as r`)).toMatchObject({ token: expect.any(String) });
    expect(await one(`select count(*)::int as r from expo.placement`)).toBe(1);
    expect(await one(`select jsonb_agg(r.name || r.grp order by r.name, r.course) as r from expo.roster r`)).toEqual(['Abby第三組：換過來', '測試乙第二組：積木', '測試甲第二組：積木', '測試甲第一組：風箏']);
  });
});
