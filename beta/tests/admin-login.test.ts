// 後台帳號：和大家用同一個登入頁，登入就進後台。密碼可能只有 4 碼，所以鎖定比其他帳號嚴很多。
import { beforeEach, describe, expect, it } from 'vitest';
import type { AdminOverview, LoginResult, MeState } from '../shared/types.ts';
import { adminFunctions, account, call, db, invest, phase, PW, ROSTER, useInvestServer, W, type Err } from './kit.ts';

useInvestServer();

const NAME = '後台測試員';
const PIN = '5208';
const create = (name = NAME, pin = PIN) => db.pg.query('select lab.set_admin_account($1, $2)', [name, pin]);
const enter = (password = PIN, name = NAME) => call<LoginResult & Err>('lab_login', { name, password });
const overview = (pw: string) => call<AdminOverview & Err>('lab_admin_overview', { pw });
const row = async () => (await overview(PW)).accounts.find((a) => a.name === NAME);
const save = (entry: Record<string, unknown>) =>
  call<{ ok: boolean; errors: string[] }>('lab_admin_account_save', { pw: PW, apply: true, entries: [{ name: NAME, ...entry }] });

beforeEach(() => create());

describe('後台帳號登入', () => {
  it('登入拿到的憑證可以進後台；登出、滿 12 小時、換密碼之後就不行', async () => {
    const { token, me } = await enter();
    expect(me.role).toBe('admin');
    expect((await overview(token)).error).toBeUndefined();
    expect((await call<AdminOverview & Err>('lab_admin_set_active', { pw: token, course: 'thu' })).active).toBe('thu');

    await db.pg.exec(`update lab.session set created_at = now() - interval '11 hours 59 minutes' where true`);
    expect((await overview(token)).error).toBeUndefined();
    await db.pg.exec(`update lab.session set created_at = now() - interval '12 hours' where true`);
    expect((await overview(token)).error).toBe('unauthorized');
    expect((await call<Err>('lab_me', { token })).error).toBe('bad_session');

    const b = (await enter()).token;
    await call('lab_logout', { token: b });
    expect((await overview(b)).error).toBe('unauthorized');

    const c = (await enter()).token;
    await create(NAME, '6419');
    expect((await overview(c)).error).toBe('unauthorized');
    expect((await enter()).error).toBe('bad_password');
    expect((await enter('6419')).token).toBeTruthy();
  });

  it('其他身分的憑證、亂編的憑證、4 碼本身都進不了後台；猜憑證也不會害備用密碼被鎖', async () => {
    const others = [(await call<LoginResult>('lab_login', { name: '甲', password: '0101' })).token];
    for (const role of ['mentor', 'teacher', 'staff', 'guest'] as const) others.push(await account(`${role}甲`, role));
    for (const pw of [...others, 'a'.repeat(64), '0'.repeat(64)]) expect((await overview(pw)).error).toBe('unauthorized');
    for (let i = 0; i < 20; i++) await overview('b'.repeat(64));
    expect((await call<{ ok?: boolean }>('lab_admin_check', { pw: PW })).ok).toBe(true);
    for (const pw of [PIN, '', null, NAME]) expect((await call<Err>('lab_admin_check', { pw })).error).toBe('unauthorized');
  });

  it('現場同一個 IP 有人亂猜備用密碼、鎖住了：已經登入的助教照常操作', async () => {
    const { token } = await enter();
    for (let i = 0; i < 12; i++) await call('lab_admin_check', { pw: 'wrong' });
    expect((await call<Err>('lab_admin_check', { pw: PW })).error).toBe('locked');
    expect((await overview(token)).error).toBeUndefined();
  });

  it('備用密碼 12 個字以上：同一個 IP 被鎖住時也能進；短的照鎖。剛好是 64 個十六進位字的也能用', async () => {
    const check = async (pw: string) => (await call<Err>('lab_admin_check', { pw })).error;
    const setPw = (pw: string) => db.pg.query('select lab.set_admin_password($1)', [pw]);
    for (const [pw, error] of [['很長的備用密碼有十二個字', undefined], ['long-backup-1', undefined], ['短的備用密碼', 'locked']] as const) {
      await db.pg.exec('delete from lab.admin_guard where true');
      await setPw(pw);
      for (let i = 0; i < 12; i++) await check('wrong');
      expect(await check('wrong')).toBe('locked');
      expect([pw, await check(pw)]).toEqual([pw, error]);
    }
    await db.pg.exec('delete from lab.admin_guard where true');
    await setPw('a1'.repeat(32));
    expect(await check('a1'.repeat(32))).toBeUndefined();
    expect(await check('b2'.repeat(32))).toBe('unauthorized');
    await setPw(PW);
  });

  it('所有後台功能都認憑證：學生的憑證一律擋掉', async () => {
    const { token } = await call<LoginResult>('lab_login', { name: '甲', password: '0101' });
    const fns = await adminFunctions();
    expect(fns.length).toBeGreaterThan(25);
    for (const { name, args } of fns) {
      const r = await call<Err>(name, Object.fromEntries(args.map((a) => [a, a === 'pw' ? token : null])));
      expect([name, r.error]).toEqual([name, 'unauthorized']);
    }
  });
});

describe('後台帳號的鎖定', () => {
  const until = async () =>
    (await db.pg.query<{ m: number | null }>(`select round(extract(epoch from locked_until - now()) / 60)::int as m from lab.account where name = $1`, [NAME])).rows[0].m;
  const expire = () => db.pg.query(`update lab.account set locked_until = now() - interval '1 second' where name = $1`, [NAME]);

  it('錯 3 次鎖 5 分鐘、6 次 30 分鐘、之後每 3 次 12 小時；鎖住時密碼對也不能登入', async () => {
    const mins: (number | null)[] = [];
    for (let i = 1; i <= 12; i++) {
      expect((await enter('0000')).error).toBe('bad_password');
      mins.push(await until());
      if (i % 3 === 0) {
        expect((await enter()).error).toBe('admin_locked');
        await expire();
      }
    }
    expect(mins).toEqual([null, null, 5, null, null, 30, null, null, 720, null, null, 720]);
    expect((await enter()).token).toBeTruthy();
    expect((await row())!.fails).toBe(0);
  });

  it('被鎖住時，已經登入的不受影響；用備用密碼進後台可以解鎖', async () => {
    const { token } = await enter();
    for (let i = 0; i < 3; i++) await enter('0000');
    expect(await enter()).toMatchObject({ error: 'admin_locked', message: '錯太多次，5 分鐘後再試，急的話用備用密碼' });
    expect((await overview(token)).error).toBeUndefined();
    expect(await row()).toMatchObject({ locked: true, fails: 3, role: 'admin' });
    expect((await save({ role: 'admin', unlock: true })).ok).toBe(true);
    expect((await enter()).token).toBeTruthy();
  });
});

describe('後台帳號和其他身分分開', () => {
  it('不能投資、評分、填互評；也不算進在場人數', async () => {
    await phase('wed', 'open');
    const { token } = await enter();
    const args = { token, course: 'wed' };
    expect((await call<Err>('lab_invest', { ...args, grp: '第1組', amount: 10 * W })).error).toBe('forbidden');
    expect((await db.pg.query('select 1 from lab.alloc')).rows).toEqual([]);
    expect((await db.pg.query('select 1 from lab.presence')).rows).toEqual([]);
    await invest('甲', '第2組', 10 * W);
  });

  it('只有業師能評分：老師、助理、來賓、學生、後台帳號都不行', async () => {
    await phase('wed', 'open');
    const tokens = {
      teacher: await account('老師甲', 'teacher'),
      staff: await account('助理甲', 'staff'),
      guest: await account('來賓甲', 'guest'),
      student: (await call<LoginResult>('lab_login', { name: '甲', password: '0101' })).token,
      admin: (await enter()).token,
    };
    for (const [role, token] of Object.entries(tokens)) {
      expect([role, (await call<Err>('lab_judge', { token })).error]).toEqual([role, 'forbidden']);
      expect([role, (await call<Err>('lab_judge_save', { token, course: 'wed', grp: '第1組', item: 'creative', value: 90 })).error]).toEqual([role, 'forbidden']);
    }
    // 老師、助理可以投資
    for (const token of [tokens.teacher, tokens.staff]) expect((await call<Err>('lab_invest', { token, course: 'wed', grp: '第1組', amount: 10 * W })).error).toBeUndefined();
  });

  it('後台裡看不到它的密碼，也不能在後台新增、改成別的身分、改密碼或刪除', async () => {
    expect(await row()).toMatchObject({ role: 'admin', pin: null, hasPassword: true });
    expect((await db.pg.query('select pin from lab.account where name = $1', [NAME])).rows[0]).toEqual({ pin: null });
    for (const e of [{ role: 'staff' }, { role: 'mentor', reset: true }, { role: 'staff', password: '1111' }, { role: 'student', password: '1111' }, { role: 'admin', password: '1111' }, { role: 'admin' }]) {
      expect((await save(e)).ok).toBe(false);
    }
    expect((await call<{ ok: boolean }>('lab_admin_account_save', { pw: PW, apply: true, entries: [{ name: '新的人', role: 'admin', password: '1111' }] })).ok).toBe(false);
    expect((await call<Err>('lab_admin_judge_save', { pw: PW, name: NAME, courses: {} })).error).toBe('is_admin');
    expect((await call<Err>('lab_admin_account_delete', { pw: PW, name: NAME })).error).toBe('is_admin');
    expect((await enter()).me.role).toBe('admin');
  });

  it('名單匯入、改名都不能把後台帳號變成學生', async () => {
    const imp = (entries: unknown[]) => call<{ ok: boolean; applied: boolean; errors: string[] }>('lab_admin_roster', { pw: PW, apply: true, entries });
    const added = await imp([...ROSTER, { name: ` ${NAME} `, course: 'wed', group: '第1組' }]);
    expect(added.errors).toEqual([`第 ${ROSTER.length + 1} 筆：「${NAME}」是後台帳號的名字，不能放進學生名單`]);
    const renamed = await imp(ROSTER.map((r) => (r.name === '乙' ? { ...r, name: `乙→${NAME}` } : r)));
    expect(renamed.applied).toBe(false);
    expect((await enter()).me.role).toBe('admin');
    expect((await call<MeState & Err>('lab_login', { name: '乙', password: '0101' })).error).toBeUndefined();
  });

  it('已經是學生或其他身分的名字，不能建成後台帳號', async () => {
    await account('助理乙', 'staff');
    for (const n of ['甲', '助理乙', ' ']) await expect(create(n)).rejects.toThrow();
    for (const pin of ['123', '    ', ' 12 ']) await expect(create('新名字', pin)).rejects.toThrow();
  });
});
