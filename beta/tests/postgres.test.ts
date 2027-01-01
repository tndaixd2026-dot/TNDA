// 真正的 Postgres 才測得到的事：權限（anon 角色）、同時操作（鎖、鎖死、封盤競賽）。PGlite 只有一條連線，測不出來。
// 平常會略過；要跑時給一個「可以隨便用」的 Postgres 16 的管理員連線，會自己建立並刪除暫時的資料庫：
//   PG_TEST_URL=postgres://postgres@127.0.0.1:54329/postgres npx vitest run tests/postgres.test.ts
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg } from '../server/pg.ts';
import type { PlacementConflict, PlacementState } from '../shared/placement.ts';
import type { AdminScoring, JudgeSaved, JudgeState, PeerState } from '../shared/score.ts';
import type { AdminOverview, MeState, PublicState } from '../shared/types.ts';
import type { Err } from './kit.ts';

const ADMIN_URL = process.env.PG_TEST_URL ?? '';
const NAME = `lab_test_${process.pid}`;
const PW = 'admin';
const urlFor = (user: string, dbName: string) => {
  const u = new URL(ADMIN_URL);
  u.username = user;
  u.password = 'test';
  u.pathname = `/${dbName}`;
  return u.toString();
};

describe.skipIf(!ADMIN_URL)('真正的 Postgres', () => {
  let db: Awaited<ReturnType<typeof openPg>>;
  /** 用擁有者身分查資料表 */
  let owner: pg.Pool;
  const failures: string[] = [];
  const open = (poolSize = 20) =>
    openPg({
      url: urlFor('lab_owner', NAME), adminPassword: PW, scene: 'live', poolSize,
      onError: (fn, e) => failures.push(`${e.code} ${fn}: ${e.message}`),
    });
  const call = <T,>(fn: string, args: Record<string, unknown> = {}, ip = '10.0.0.1') => db.rpc(fn, args, { ip }) as Promise<T>;
  const phase = (course: string, action: string) => call<AdminOverview & Err>('lab_admin_phase', { pw: PW, course, action });
  const scene = async (s: string) => expect((await call<Err>('lab_admin_test_scene', { pw: PW, scene: s })).error).toBeUndefined();
  const scoring = () => call<AdminScoring>('lab_admin_scoring', { pw: PW });
  const login = async (name: string, password: string) => (await call<{ token: string }>('lab_login', { name, password })).token;

  beforeAll(async () => {
    const admin = new pg.Client(ADMIN_URL);
    await admin.connect();
    // 和 Supabase 一樣：擁有者不是超級使用者
    const { rows } = await admin.query(`select 1 from pg_roles where rolname = 'lab_owner'`);
    if (!rows.length) await admin.query(`create role lab_owner login createrole password 'test'`);
    for (const r of ['anon', 'authenticated']) {
      const { rows: has } = await admin.query('select 1 from pg_roles where rolname = $1', [r]);
      if (!has.length) await admin.query(`create role ${r} nologin noinherit`);
      await admin.query(`grant ${r} to lab_owner with admin option`);
    }
    await admin.query(`create database ${NAME} owner lab_owner`);
    await admin.end();
    db = await open();
    owner = new pg.Pool({ connectionString: urlFor('lab_owner', NAME), max: 5 });
  }, 60_000);
  afterAll(async () => {
    await owner?.end();
    await db?.close();
    const admin = new pg.Client(ADMIN_URL);
    await admin.connect();
    await admin.query(`drop database if exists ${NAME} with (force)`);
    await admin.end();
  });

  it('SQL 檔重複執行：函式更新、資料和登入都還在', async () => {
    const token = await login('王小明', '0101');
    await owner.query(`update lab.group_info set slogan = '自己改的' where course = 'wed' and grp like '第1組%'`);
    const before = await scoring();
    const again = await open(2);
    await again.close();
    expect((await call<MeState>('lab_me', { token })).name).toBe('王小明');
    expect((await call<PublicState>('lab_state')).courses.wed.groups[0].slogan).toBe('自己改的');
    expect((await scoring()).courses).toEqual(before.courses);
  });

  describe('權限：網頁用的 anon 角色', () => {
    const denied = async (client: pg.PoolClient, sql: string) => {
      await client.query('savepoint s');
      const code = await client.query(sql).then(
        () => 'ok',
        (e: { code: string }) => e.code,
      );
      await client.query('rollback to savepoint s');
      return code;
    };

    it.each(['anon', 'authenticated'])('%s 不能讀寫任何 lab 資料表和序號，也不能呼叫內部函式', async (role) => {
      const { rows: rel } = await owner.query<{ name: string; kind: string; rls: boolean }>(
        `select c.relname as name, c.relkind as kind, c.relrowsecurity as rls from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'lab' and c.relkind in ('r', 'S', 'v', 'm')`);
      const tables = rel.filter((r) => r.kind === 'r');
      expect(tables.length).toBeGreaterThan(20);
      expect(tables.filter((t) => !t.rls)).toEqual([]);
      const { rows: fns } = await owner.query<{ sig: string; name: string; n: number }>(
        `select p.oid::regprocedure::text as sig, p.proname as name, p.pronargs::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'lab'`);
      expect(fns.length).toBeGreaterThan(50);
      const c = await owner.connect();
      try {
        await c.query('begin');
        await c.query(`set local role ${role}`);
        const { rows: who } = await c.query('select current_user as u');
        expect(who[0].u).toBe(role);
        for (const t of tables) {
          for (const sql of [`select * from lab.${t.name}`, `insert into lab.${t.name} default values`, `delete from lab.${t.name}`]) {
            expect([sql, await denied(c, sql)]).toEqual([sql, '42501']);
          }
        }
        for (const s of rel.filter((r) => r.kind === 'S')) expect(await denied(c, `select nextval('lab.${s.name}')`)).toBe('42501');
        for (const f of fns) {
          const sql = `select lab.${f.name}(${Array.from({ length: f.n }, () => 'null').join(', ')})`;
          expect([f.sig, await denied(c, sql)]).toEqual([f.sig, '42501']);
        }
        // 就算哪天不小心開了 schema 的使用權，函式和資料表本身也沒有權限
        const { rows: leaked } = await c.query(
          `select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'lab' and has_function_privilege($1::name, p.oid, 'execute') and p.prorettype <> 'trigger'::regtype
           union all
           select k.relname from pg_class k join pg_namespace n on n.oid = k.relnamespace
             where n.nspname = 'lab' and k.relkind = 'r' and has_table_privilege($1::name, k.oid, 'select, insert, update, delete')`, [role]);
        expect(leaked).toEqual([]);
        await c.query('rollback');
      } finally {
        c.release();
      }
    });

    it('public 裡 anon 能執行的只有 lab_*，都是 security definer；拿不到檔案、不能建表', async () => {
      const { rows } = await owner.query<{ name: string; definer: boolean; cfg: string[] | null; ok: boolean }>(
        `select p.proname as name, p.prosecdef as definer, p.proconfig as cfg, has_function_privilege('anon', p.oid, 'execute') as ok
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`);
      expect(rows.length).toBeGreaterThan(40);
      for (const f of rows) expect([f.name, f.definer, f.ok, f.cfg]).toEqual([expect.stringMatching(/^lab_/), true, true, ['search_path=""']]);
      const c = await owner.connect();
      try {
        await c.query('begin');
        await c.query('set local role anon');
        expect(await denied(c, 'create table public.x (a int)')).toBe('42501');
        expect(await denied(c, `select pg_read_file('/etc/passwd')`)).toBe('42501');
        await c.query('rollback');
      } finally {
        c.release();
      }
    });
  });

  describe('同時操作', () => {
    it('背景音樂：播放的電腦自己停下來，和別台剛按的播放同時送到：播放不會被蓋掉', async () => {
      type M = { cmd: number; playing: boolean };
      const music = (patch: Record<string, unknown>) => call<M>('lab_admin_music', { pw: PW, patch });
      let last = await music({ device: 'tab-a' });
      for (let i = 0; i < 100; i++) {
        const seen = (await music({ play: 'before' })).cmd;
        await Promise.all([music({ play: 'break' }), music({ pause: true, cmd: seen })]);
        last = await music({});
        // 先停再播，或先播、停的那個不算數：最後都是在播
        expect([i, last.playing]).toEqual([i, true]);
      }
      expect(failures).toEqual([]);
    });

    const judgeTokens = () => Promise.all([...'ABCDEFG'].map((x, i) => login(`業師${x}`, String(1001 + i))));
    const snapshot = async () => (await owner.query(`select * from lab.score where course = 'wed' order by grp, name_key`)).rows;

    it('封盤競賽：業師一直按分數時封盤，重複 100 次；封盤後的分數不會再變，回應「存好了」的一定有存進去', async () => {
      await scene('live');
      const tokens = await judgeTokens();
      const order = (await call<AdminOverview>('lab_admin_overview', { pw: PW })).courses.wed.order;
      let savedCount = 0;
      let lockedCount = 0;
      const waits: number[] = [];
      for (let round = 0; round < 100; round++) {
        let stop = false;
        /** 每位業師最後一次「存好了」的值 */
        const last = new Map<number, { grp: string; value: number }>();
        const judges = tokens.map(async (token, i) => {
          const grp = order[(round + i) % 5];
          for (let n = 0; !stop; n++) {
            const value = (round * 7 + i * 13 + n) % 101;
            const r = await call<JudgeSaved & Err>('lab_judge_save', { token, course: 'wed', grp, item: 'creative', value });
            if (r.error) {
              expect(r.error).toBe('locked');
              lockedCount++;
            } else {
              expect(r.score.creative).toBe(value);
              last.set(i, { grp, value });
              savedCount++;
            }
          }
        });
        await new Promise((r) => setTimeout(r, Math.random() * 8));
        const t0 = Date.now();
        expect((await phase('wed', 'close')).error).toBeUndefined();
        waits.push(Date.now() - t0);
        const atClose = await snapshot();
        await new Promise((r) => setTimeout(r, 10)); // 封盤後繼續按
        stop = true;
        await Promise.all(judges);
        expect(await snapshot()).toEqual(atClose);
        for (const [i, v] of last) {
          expect(atClose.find((s) => s.grp === v.grp && s.name_key === `業師${'abcdefg'[i]}`).creative).toBe(v.value);
        }
        expect((await phase('wed', 'reopen')).error).toBeUndefined();
      }
      console.log(`封盤競賽 100 次：存成功 ${savedCount}、被鎖住 ${lockedCount}；按下封盤到完成最久 ${Math.max(...waits)} 毫秒`);
      expect(savedCount).toBeGreaterThan(100);
      expect(lockedCount).toBeGreaterThan(100);
      expect(failures).toEqual([]);
    }, 120_000);

    it('暗盤時間到的瞬間大家同時查詢、下單、評分：只封盤一次，結果和分數不再變', async () => {
      const tokens = await judgeTokens();
      const student = await login('王小明', '0101');
      for (let round = 0; round < 10; round++) {
        await scene('dark');
        const order = (await call<AdminOverview>('lab_admin_overview', { pw: PW })).courses.wed.order;
        await owner.query(`update lab.course set dark_ends_at = now() + interval '60 milliseconds' where course = 'wed'`);
        const jobs: Promise<unknown>[] = [];
        const t0 = Date.now();
        while (Date.now() - t0 < 120) {
          jobs.push(call('lab_state'));
          jobs.push(call('lab_invest', { token: student, course: 'wed', grp: order[1], amount: Math.floor(Math.random() * 100) * 10_000 }));
          jobs.push(call('lab_judge_save', { token: tokens[jobs.length % 7], course: 'wed', grp: order[0], item: 'visual', value: jobs.length % 101 }));
          await new Promise((r) => setTimeout(r, 2));
        }
        await Promise.all(jobs);
        const { rows } = await owner.query(`select phase, closed_at = dark_ends_at as same,
          (select count(*)::int from lab.history h where h.course = 'wed' and h.mark = 'close') as closes,
          results = lab.compute_results('wed') as settled from lab.course where course = 'wed'`);
        // 封盤後沒有任何投資混進來：現在重算一次和凍結的結果相同
        expect(rows[0]).toEqual({ phase: 'closed', same: true, closes: 1, settled: true });
      }
      expect(failures).toEqual([]);
    }, 60_000);

    it('同一個人同時下很多單也不會超過 100 萬；登入連點兩下，兩個憑證都有效', async () => {
      await scene('live');
      const order = (await call<AdminOverview>('lab_admin_overview', { pw: PW })).courses.wed.order;
      await call('lab_admin_account_save', { pw: PW, entries: Array.from({ length: 10 }, (_, i) => ({ name: `來賓${i}`, role: 'guest', password: '7777' })), apply: true });
      const guests = await Promise.all(Array.from({ length: 10 }, (_, i) => Promise.all([1, 2, 3].map(() => login(`來賓${i}`, '7777')))));
      for (const three of guests) for (const token of three) expect((await call<MeState & Err>('lab_me', { token })).error).toBeUndefined();
      const token = guests[0][0];
      const r = await Promise.all(Array.from({ length: 40 }, (_, i) =>
        call<MeState & Err>('lab_invest', { token, course: 'wed', grp: order[i % 5], amount: 300_000 + (i % 7) * 50_000 })));
      expect(r.some((x) => x.error === 'over_budget')).toBe(true);
      const m = await call<MeState>('lab_me', { token });
      expect(m.courses.wed!.invested).toBeLessThanOrEqual(1_000_000);
      const { rows } = await owner.query(`select 1 from lab.alloc a where (select coalesce(sum(l.amount), 0) from lab.lot l
        where l.course = a.course and l.name_key = a.name_key and l.grp = a.grp) <> a.amount`);
      expect(rows).toEqual([]);
      expect(failures).toEqual([]);
    }, 30_000);

    it('同一格同時送到很多次（斷線後補送、兩台裝置）：不管誰先到，留下的都是最後按的那一次', async () => {
      await scene('live');
      const [token] = await judgeTokens();
      const grp = (await call<AdminOverview>('lab_admin_overview', { pw: PW })).courses.wed.order[0];
      let stale = 0;
      for (let turn = 0; turn < 40; turn++) {
        const t = Date.now() - 1000;
        const r = await Promise.all(Array.from({ length: 12 }, (_, i) => i).sort(() => Math.random() - 0.5).map((i) =>
          call<JudgeSaved & Err>('lab_judge_save', { token, course: 'wed', grp, item: 'creative', value: i, at: t + i })));
        stale += r.filter((x) => x.stale).length;
        const { rows } = await owner.query(`select creative from lab.score where course = 'wed' and grp = $1 and name_key = '業師a'`, [grp]);
        expect([turn, rows[0].creative]).toEqual([turn, 11]);
      }
      expect(stale).toBeGreaterThan(0);
      expect(failures).toEqual([]);
    }, 30_000);

    it('大家正在按分數時開始正式評分：彩排的分數一筆都不會混進來', async () => {
      const tokens = await judgeTokens();
      let old = 0;
      for (let turn = 0; turn < 20; turn++) {
        await scene('live');
        for (const c of ['wed', 'thu']) await call('lab_admin_reset', { pw: PW, course: c });
        await owner.query('update lab.event set official_at = null where id = 1');
        const order = (await call<AdminOverview>('lab_admin_overview', { pw: PW })).courses.wed.order;
        const { round } = await call<JudgeState>('lab_judge', { token: tokens[0] });
        expect(round).toBe(0);
        let stop = false;
        const judges = tokens.map(async (token, i) => {
          for (let n = 0; !stop; n++) {
            const r = await call<JudgeSaved & Err>('lab_judge_save', { token, course: 'wed', grp: order[(n + i) % 5], item: 'visual', value: 50, at: Date.now(), round });
            if (r.error) expect(r.error).toBe('old_round');
            if (r.error) old++;
          }
        });
        await new Promise((r) => setTimeout(r, Math.random() * 15));
        expect((await call<AdminScoring & Err>('lab_admin_scores_start', { pw: PW })).error).toBeUndefined();
        await new Promise((r) => setTimeout(r, 5));
        stop = true;
        await Promise.all(judges);
        expect((await owner.query('select 1 from lab.score where creative is not null or visual is not null or experience is not null')).rows).toEqual([]);
        // 換成新的一輪就能存
        const now = await call<JudgeState>('lab_judge', { token: tokens[0] });
        expect(now.round).toBeGreaterThan(0);
        expect((await call<Err>('lab_judge_save', { token: tokens[0], course: 'wed', grp: order[0], item: 'visual', value: 60, at: Date.now(), round: now.round })).error).toBeUndefined();
      }
      expect(old).toBeGreaterThan(0);
      expect(failures).toEqual([]);
    }, 60_000);

    it('兩台裝置同時存互評草稿：只有一台成功，另一台拿到對方的內容', async () => {
      await scene('peer');
      const { rows: empty } = await owner.query<{ name: string }>(`select r.name from lab.roster r where r.course = 'wed'
        and not exists (select 1 from lab.peer_form f where f.course = 'wed' and f.name_key = r.name_key) order by r.name limit 5`);
      expect(empty.length).toBeGreaterThan(0);
      for (const { name } of empty) {
        const token = await login(name, '0101');
        let base = 0;
        // 第一輪連那一列都還沒有，之後是改同一列
        for (let turn = 0; turn < 10; turn++) {
          type R = { draftAt?: number; conflict?: boolean; state?: PeerState };
          const r = await Promise.all([1, 2, 3, 4].map((d) =>
            call<R>('lab_peer_draft', { token, course: 'wed', form: { scores: {}, notes: {}, role: `第 ${turn} 輪、裝置 ${d}`, thanks: '' }, base })));
          const ok = r.flatMap((x, i) => (x.draftAt ? [{ at: x.draftAt, device: i + 1 }] : []));
          expect([name, turn, ok.length]).toEqual([name, turn, 1]);
          for (const x of r.filter((y) => y.conflict)) {
            expect(x.state!.courses.find((c) => c.course === 'wed')).toMatchObject({ draftAt: ok[0].at, draft: { role: `第 ${turn} 輪、裝置 ${ok[0].device}` } });
          }
          base = ok[0].at;
        }
      }
      expect(failures).toEqual([]);
    }, 30_000);

    it('同一組的兩個人同時存道具擺位：只有一個人存得進去，另一個人拿到對方的內容', async () => {
      await scene('peer');
      const { roster } = await call<AdminOverview>('lab_admin_overview', { pw: PW });
      const grp = roster.find((r) => r.name === '王小明' && r.course === 'thu')!.group;
      const names = roster.filter((r) => r.course === 'thu' && r.group === grp).map((r) => r.name);
      const tokens = await Promise.all(names.map((n) => login(n, '0101')));
      const saved = async () => (await call<PlacementState>('lab_placement', { token: tokens[0] })).courses.find((c) => c.course === 'thu')!.saved;
      for (let round = 0; round < 30; round++) {
        const base = (await saved())?.at ?? 0;
        // 每次內容都不同：和存好的一模一樣時不算衝突
        const r = await Promise.all(tokens.map((token, i) => call<Partial<PlacementConflict> & Err>('lab_placement_save', { token, course: 'thu', form: { code: String(1 + (i % 3)), lines: [], place: '', own: names[i], note: `第 ${round} 次` }, base })));
        expect(r.every((x) => !x.error)).toBe(true);
        const winner = r.flatMap((x, i) => (x.conflict ? [] : [names[i]]));
        expect(winner).toHaveLength(1);
        expect(await saved()).toMatchObject({ by: winner[0], own: winner[0] });
      }
      expect(failures).toEqual([]);
    });

    it('業師、學生正在存的時候改組名、改姓名：不會鎖死，分數、投資、互評都還在', async () => {
      await scene('live');
      const tokens = await judgeTokens();
      const student = await login('王小明', '0101');
      const start = await call<AdminOverview>('lab_admin_overview', { pw: PW });
      const mine = start.roster.find((r) => r.name === '王小明' && r.course === 'wed')!.group;
      const [first] = start.courses.wed.order;
      const target = start.courses.wed.order.find((g) => g !== mine && g !== first)!;
      await call('lab_admin_present', { pw: PW, course: 'wed', grp: target });
      let [grp, person] = [target, '王小明'];
      let stop = false;
      const saved = new Map<number, number>();
      const work = Promise.all([
        ...tokens.map(async (token, i) => {
          for (let n = 0; !stop; n++) {
            const r = await call<JudgeSaved & Err>('lab_judge_save', { token, course: 'wed', grp, item: 'creative', value: n % 101, at: Date.now() });
            if (r.error) expect(r.error).toBe('unknown_group'); // 剛好改到一半：用舊組名送的
            else saved.set(i, n % 101);
          }
        }),
        (async () => {
          for (let n = 1; !stop; n++) await call('lab_invest', { token: student, course: 'wed', grp, amount: (n % 30) * 10_000 });
        })(),
      ]);
      for (let turn = 1; turn <= 12; turn++) {
        const [g2, p2] = [`改名後的組 ${turn}`, `王大明${turn}`];
        const { roster } = await call<AdminOverview>('lab_admin_overview', { pw: PW });
        const entries = roster.map((r) => ({ ...r, group: r.course === 'wed' && r.group === grp ? g2 : r.group, name: r.name === person ? `${person}→${p2}` : r.name }));
        const r = await call<{ applied: boolean; errors: string[] } & Err>('lab_admin_roster', { pw: PW, entries, apply: true });
        expect([r.applied, r.errors]).toEqual([true, []]);
        [grp, person] = [g2, p2];
        await new Promise((x) => setTimeout(x, 20));
      }
      stop = true;
      await work;
      expect((await call<PublicState>('lab_state')).courses.wed.presenting?.group).toBe(grp);
      const cells = (await scoring()).courses.wed.groups.find((g) => g.group === grp)!.cells;
      for (const [i, v] of saved) expect(cells[`業師${'ABCDEFG'[i]}`]?.creative).toBe(v);
      const m = await call<MeState>('lab_me', { token: student });
      expect(m.name).toBe(person);
      const { rows } = await owner.query(`select a.name_key, a.grp, a.amount from lab.alloc a where (select coalesce(sum(l.amount), 0) from lab.lot l
        where l.course = a.course and l.name_key = a.name_key and l.grp = a.grp) <> a.amount`);
      expect(rows).toEqual([]);
      expect(failures).toEqual([]);
      await scene('live');
    }, 60_000);

    it('後台亂按、大家同時操作 8 秒：沒有鎖死、沒有逾時、沒有伺服器錯誤', async () => {
      await scene('award');
      const mentors = await judgeTokens();
      const names = (await owner.query<{ name: string }>('select distinct name from lab.roster')).rows.map((r) => r.name);
      const students = await Promise.all(names.slice(0, 20).map((n) => login(n, '0101')));
      const ov = await call<AdminOverview>('lab_admin_overview', { pw: PW });
      const groups = { wed: ov.courses.wed.order, thu: ov.courses.thu.order };
      const pick = <T,>(a: readonly T[]) => a[Math.floor(Math.random() * a.length)];
      const course = () => pick(['wed', 'thu'] as const);
      const rnd = (n: number) => Math.floor(Math.random() * n);
      const until = Date.now() + 8000;
      const counts = new Map<string, number>();
      const loop = async (pause: number, op: () => [string, Record<string, unknown>]) => {
        while (Date.now() < until) {
          const [fn, args] = op();
          await call(fn, args).catch(() => {}); // 錯誤由 failures 收集
          counts.set(fn, (counts.get(fn) ?? 0) + 1);
          await new Promise((r) => setTimeout(r, rnd(pause)));
        }
      };
      const admin = (): [string, Record<string, unknown>] => {
        const c = course();
        return pick<() => [string, Record<string, unknown>]>([
          () => ['lab_admin_phase', { pw: PW, course: c, action: pick(['open', 'dark', 'close', 'reopen']) }],
          () => ['lab_admin_stage', { pw: PW, action: pick(['awards', 'next', 'prev', 'market', 'summary']) }],
          () => ['lab_admin_envelope', { pw: PW, course: pick(['wed', 'thu']), award: pick(['angel', 'rocket', 'stockgod']), winners: pick([null, ['第1組']]) }],
          () => ['lab_admin_keeper', { pw: PW, name: '測試助理', keeper: rnd(2) > 0 }],
          () => ['lab_admin_angel_confirm', { pw: PW, course: c, grp: pick(groups[c]) }],
          () => ['lab_admin_angel', { pw: PW, course: c, groups: [pick(groups[c])] }],
          () => ['lab_admin_angel_cancel', { pw: PW, course: c }],
          () => ['lab_admin_judge_save', { pw: PW, name: `業師${pick([...'ABCDEFG'])}`, courses: { wed: { judging: rnd(4) > 0, reopened: rnd(2) > 0 }, thu: { judging: rnd(4) > 0, reopened: rnd(2) > 0 } } }],
          () => ['lab_admin_present', { pw: PW, course: c, grp: pick(groups[c]) }],
          () => ['lab_admin_present_jump', { pw: PW, course: c, stage: pick(['pitch', 'demo', 'review']) }],
          () => ['lab_admin_reset', { pw: PW, course: c }],
          () => ['lab_admin_order', { pw: PW, course: c, groups: [pick(groups[c])] }],
          () => ['lab_admin_event', { pw: PW, patch: { endAt: Date.now() + rnd(1e7) } }],
          () => ['lab_admin_set_active', { pw: PW, course: c }],
          () => ['lab_admin_account_save', { pw: PW, entries: [{ name: '臨時業師', role: 'mentor', password: 'abcd' }], apply: true }],
          () => ['lab_admin_account_delete', { pw: PW, name: pick(['臨時業師', '來賓1', '來賓2']) }],
          () => ['lab_admin_roster', { pw: PW, entries: ov.roster, apply: true }],
          () => ['lab_admin_roster', { pw: PW, entries: ov.roster.map((r) => (r.course === c && r.group === groups[c][0] ? { ...r, group: '臨時改的組名' } : r)), apply: true }],
          () => ['lab_admin_roster', { pw: PW, entries: ov.roster.map((r) => (r.name === '王小明' ? { ...r, name: '王小明→王大明' } : r)), apply: true }],
          () => ['lab_admin_scores_start', { pw: PW }],
          () => ['lab_admin_placement', { pw: PW }],
          () => ['lab_admin_placement_open', { pw: PW, on_off: rnd(3) > 0 }],
          () => ['lab_admin_placement_close', { pw: PW, until: Date.now() + 1 + rnd(5000) }],
          () => ['lab_admin_export', { pw: PW }],
          () => ['lab_admin_test_scene', { pw: PW, scene: pick(['live', 'dark', 'award', 'peer']) }],
          () => ['lab_admin_peer_extend', { pw: PW, course: 'wed', name: '王小明', until: Date.now() + 1e6 }],
          () => ['lab_admin_peer_extend_rest', { pw: PW, course: c, until: Date.now() + 9e8 }],
        ])();
      };
      await owner.query('update lab.config set dark_ms = 150 where id = 1');
      const blank = { scores: {}, notes: {}, role: 'x', thanks: 'y' };
      await Promise.all([
        ...Array.from({ length: 4 }, () => loop(10, admin)),
        ...mentors.map((token) => loop(20, () => { const c = course(); return ['lab_judge_save', { token, course: c, grp: pick(groups[c]), item: pick(['creative', 'visual', 'experience']), value: rnd(101), at: Date.now() - rnd(3000) }]; })),
        ...students.map((token) => loop(40, () => { const c = course(); return pick<[string, Record<string, unknown>]>([
          ['lab_invest', { token, course: c, grp: pick(groups[c]), amount: rnd(40) * 10_000 }],
          ['lab_me', { token }],
          ['lab_peer_draft', { token, course: c, form: blank }],
          ['lab_peer_draft', { token, course: c, form: blank, base: Date.now() - rnd(3000) }],
          ['lab_peer', { token }],
          ['lab_placement', { token }],
          ['lab_placement_save', { token, course: c, form: { code: '1', lines: ['擺法：中間'], place: '', own: 'x', note: '' }, base: pick([0, 9e15]) }],
        ]); })),
        ...Array.from({ length: 6 }, () => loop(20, () => pick<[string, Record<string, unknown>]>([['lab_state', {}], ['lab_history', {}], ['lab_login', { name: pick(['來賓1', '來賓2', '臨時業師']), password: pick(['7777', 'abcd']) }]]))),
      ]);
      await owner.query('update lab.config set dark_ms = 300000 where id = 1');
      console.log(`亂按 8 秒：${[...counts.values()].reduce((a, b) => a + b, 0)} 次呼叫、${counts.size} 種函式`);
      expect(failures).toEqual([]);
      await scene('live');
    }, 60_000);
  });
});
