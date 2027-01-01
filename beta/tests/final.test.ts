// 正式活動用的那一套（expo）：和測試版（lab）放在同一個資料庫，名單從投資網（invest）複製，三邊互不影響
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finalNames } from '../scripts/final-names.mjs';
import { SCHEMA_SQL, TEST_SEED_SQL } from '../server/db.ts';

const root = resolve(import.meta.dirname, '..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
const COPY = read('supabase/final-copy.sql');
const CLONE = read('supabase/final-from-beta.sql');
let pg: PGlite;
const one = async <T,>(sql: string, args: unknown[] = []) => (await pg.query<{ r: T }>(sql, args)).rows[0]!.r;
/** 一整套資料表的內容，用來比對有沒有被動到 */
const dump = async (schema: string) => {
  const { rows } = await pg.query<{ t: string }>(`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relkind = 'r' order by 1`, [schema]);
  const out: Record<string, unknown> = {};
  for (const { t } of rows) out[t] = await one(`select coalesce(jsonb_agg(to_jsonb(x) order by to_jsonb(x)::text), '[]') as r from ${schema}.${t} x`);
  return out;
};

/** 正式版的每一張表、每個函式、限制、索引、觸發、權限和預設資料，寫成一行一行來比對 */
const catalog = (db: PGlite) => db.query<{ x: string }>(`
  select format('fn %s.%s(%s) %s %s %s', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), pg_get_functiondef(p.oid),
                has_function_privilege('anon', p.oid, 'execute'), (select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a)) as x
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'expo' or starts_with(p.proname, 'expo_')
  union all select format('col %s.%s %s %s %s %s %s', c.relname, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid), c.relrowsecurity, c.relacl)
    from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
    where c.relnamespace = 'expo'::regnamespace and c.relkind = 'r'
  union all select format('con %s %s %s', c.conrelid::regclass, c.conname, pg_get_constraintdef(c.oid)) from pg_constraint c where c.connamespace = 'expo'::regnamespace
  union all select format('idx %s', regexp_replace(i.indexdef, 'INDEX \\S+ ', 'INDEX ')) from pg_indexes i where i.schemaname = 'expo'
  union all select format('trg %s', pg_get_triggerdef(g.oid)) from pg_trigger g join pg_class c on c.oid = g.tgrelid where c.relnamespace = 'expo'::regnamespace and not g.tgisinternal
  union all select format('seq %s %s', s.sequencename, s.last_value) from pg_sequences s where s.schemaname = 'expo'
  union all select format('ns %s', n.nspacl) from pg_namespace n where n.nspname = 'expo'
  union all select format('row %s', x) from (select to_jsonb(t) as x from expo.config t union all select to_jsonb(t) from expo.course t union all select to_jsonb(t) from expo.event t
    union all select to_jsonb(t) from expo.music t union all select to_jsonb(t) from expo.slide t union all select to_jsonb(t) from expo.account t) q`).then((r) => r.rows.map((y) => y.x).sort());

const ROLES = 'create role anon; create role authenticated; create role service_role';
beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(ROLES);
  await pg.exec(read('../invest/supabase/schema.sql'));
  await pg.exec(SCHEMA_SQL);
  await pg.exec(`
    insert into invest.roster (course, name_key, name, grp) values
      ('wed', '測試甲', '測試甲', '第一組：風箏'), ('thu', '測試甲', '測試甲', '第二組：積木'), ('wed', 'abby', 'Abby', '第二組：回音');
    select invest.ensure_student_accounts();
    select invest.set_password('測試甲', '0926');
    insert into invest.account (name_key, name, role) values ('某業師', '某業師', 'mentor');
    insert into invest.group_info (course, grp, slogan) values ('wed', '第一組：風箏', '飛起來'), ('wed', '第九組：沒有人', '不要帶過來');
    select lab.set_admin_account('小幫手', '7788'); select lab.set_admin_password('backup-pass');
    update lab.music set client_id = 'cid', playlist = 'pl' where id = 1;`);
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

  it('照測試版複製出來的，和完整的 SQL 建出來的一模一樣；測試用的表、函式和資料不會帶過來；已經有正式版就停下來', async () => {
    const dbs = [new PGlite(), new PGlite()];
    try {
      const [a, b] = await Promise.all(dbs.map(async (db, i) => {
        await db.exec(ROLES);
        if (i === 0) {
          await db.exec(SCHEMA_SQL);
          await db.exec(TEST_SEED_SQL);
          await db.exec(CLONE);
        } else await db.exec(finalNames(SCHEMA_SQL));
        return catalog(db);
      }));
      expect(a!.length).toBeGreaterThan(400);
      expect(a).toEqual(b);
      await expect(dbs[0]!.exec(CLONE)).rejects.toThrow('已經有正式版的資料庫了');
    } finally {
      await Promise.all(dbs.map((db) => db.close()));
    }
  }, 60_000);

  it('後台帳號和備用密碼跟測試版一樣；播放清單帶過來，但沒有在播', async () => {
    expect(await one(`select public.expo_login('小幫手', '7788') as r`)).toMatchObject({ token: expect.any(String), me: { role: 'admin' } });
    expect(await one(`select public.expo_admin_overview('backup-pass') ? 'roster' as r`)).toBe(true);
    expect(await one(`select to_jsonb(m) as r from expo.music m`)).toMatchObject({ client_id: 'cid', playlist: 'pl', playing: false, device: null });
  });

  it('學生用投資網的名字和密碼登入正式版，看得到自己的組；測試版沒有這個人', async () => {
    const res = await one<{ token: string; me: { role: string } }>(`select public.expo_login('測試甲', '0926') as r`);
    expect(res.me.role).toBe('student');
    const s = await one<{ courses: { group: string; stage: string }[] }>(`select public.expo_placement($1) as r`, [res.token]);
    expect(s.courses.map((c) => [c.group, c.stage])).toEqual([['第一組：風箏', 'vsai-1'], ['第二組：積木', 'cross-2']]);
    expect(await one(`select public.lab_login('測試甲', '0926') as r`)).toMatchObject({ error: expect.any(String) });
    expect(await one(`select public.expo_state() -> 'event' ->> 'test' as r`)).toBe('false');
    expect(await one(`select jsonb_agg(a.name) as r from expo.account a where a.role <> 'student'`)).toEqual(['小幫手']);
    expect(await one(`select jsonb_agg(g.slogan) as r from expo.group_info g`)).toEqual(['飛起來']);
  });

  it('資料庫更新（整份 SQL 再執行一次）：已經填的、改過的組別和密碼、刪掉的投影片都不變；名單只能複製一次，不會把刪掉的人帶回來', async () => {
    const { token } = await one<{ token: string }>(`select public.expo_login('測試甲', '0926') as r`);
    await pg.query(`select public.expo_placement_save($1, 'wed', '{"code":null,"lines":[],"place":"放中間","own":"","note":""}'::jsonb, 0)`, [token]);
    await pg.exec(`
      select expo.set_password('測試甲', '1111'); select expo.set_password('abby', '2222');
      update expo.roster set grp = '第三組：換過來' where name_key = 'abby';
      insert into invest.roster (course, name_key, name, grp) values ('thu', '測試乙', '測試乙', '第二組：積木');
      delete from expo.slide where true;`);
    const before = await dump('expo');
    await pg.exec(finalNames(SCHEMA_SQL));
    expect(await dump('expo')).toEqual(before);
    await expect(pg.exec(COPY)).rejects.toThrow('已經有名單了');
    expect(await one(`select public.expo_login('測試甲', '1111') as r`)).toMatchObject({ token: expect.any(String) });
    expect(await one(`select public.expo_login('Abby', '2222') as r`)).toMatchObject({ token: expect.any(String) });
    expect(await one(`select count(*)::int as r from expo.placement`)).toBe(1);
    expect(await one(`select jsonb_agg(r.name || r.grp order by r.name, r.course) as r from expo.roster r`)).toEqual(['Abby第三組：換過來', '測試甲第二組：積木', '測試甲第一組：風箏']);
  });
});
