// 投資畫面下面那排小人物：誰在裡面、什麼時候有反應；沒有名字，暗盤不說投哪一組、多少錢
import { describe, expect, it } from 'vitest';
import { crowdRows, facesSeen, nextCrowd, CROWD_MS, type CrowdPerson } from '../shared/crowd.ts';
import { account, call, db, invest, login, me, phase, PW, useInvestServer, W } from './kit.ts';

useInvestServer();

const png = (s: string) => `data:image/png;base64,${Buffer.from(s).toString('base64')}`;
const crowd = async (seen = 0, course = 'wed') => (await call<{ people: CrowdPerson[] }>('lab_crowd', { course, seen })).people;

describe('大螢幕拿到的小人物', () => {
  it('開盤以後才有；這一場登入過的人一人一個，先登入的在前面，只有號碼和大頭', async () => {
    await call('lab_admin_faces_save', { pw: PW, faces: { 甲: png('a') } });
    await phase('wed', 'open');
    await login('乙');
    await login('甲');
    await account('巴老', 'guest');
    await account('業師A', 'mentor');
    await login('丁'); // 只修週四
    const people = await crowd();
    expect(people).toEqual([1, 2, 3, 4].map((n) => ({ n, face: n === 2 ? png('a') : null })));
    await expect(crowd(0, 'thu')).resolves.toEqual([]);
  });

  it('還沒開盤、封盤以後拿不到任何人的大頭；後台帳號不算', async () => {
    await login('乙');
    await expect(crowd()).resolves.toEqual([]);
    await phase('wed', 'open');
    await db.pg.query(`select lab.set_admin_account('後台員', '5208')`);
    await call('lab_login', { name: '後台員', password: '5208' });
    await me('乙');
    await expect(crowd()).resolves.toHaveLength(1);
    await phase('wed', 'close');
    await expect(crowd()).resolves.toEqual([]);
  });

  it('大頭只送大螢幕還沒有的', async () => {
    await phase('wed', 'open');
    await login('乙');
    await login('甲');
    expect((await crowd(1)).map((p) => 'face' in p)).toEqual([false, true]);
  });

  it('開盤中看得到最近一筆投哪一組、多少；撤回不會有反應', async () => {
    await phase('wed', 'open');
    await invest('乙', '第1組', 10 * W);
    const [a] = await crowd();
    expect(a).toMatchObject({ group: '第1組', amount: 10 * W });
    await invest('乙', '第3組', 20 * W);
    const [b] = await crowd();
    expect(b).toMatchObject({ group: '第3組', amount: 20 * W });
    expect(b.bet).toBeGreaterThan(a.bet!);
    await invest('乙', '第3組', 5 * W);
    expect((await crowd())[0].bet).toBe(b.bet);
  });

  it('暗盤只知道有投：沒有組別和金額，撤回開盤時投的也看不出來', async () => {
    await phase('wed', 'open');
    await invest('乙', '第1組', 10 * W);
    await login('甲');
    await phase('wed', 'dark');
    const [a, b] = (await crowd()).map((p) => p.n);
    const quiet = [{ n: a }, { n: b }];
    await expect(crowd(9)).resolves.toEqual(quiet);
    await invest('乙', '第1組', 0);
    await expect(crowd(9)).resolves.toEqual(quiet);
    await invest('甲', '第2組', 30 * W);
    const after = await crowd(9);
    expect(after).toEqual([{ n: a }, { n: b, bet: expect.any(Number) }]);
  });

  it('來賓登入過不會影響人數、結算和股神獎；刪掉帳號就不見', async () => {
    const guest = await account('巴老', 'guest');
    await phase('wed', 'open');
    await call('lab_me', { token: guest });
    await expect(crowd()).resolves.toHaveLength(1);
    const pub = await call<{ courses: { wed: { joined: number; students: number } } }>('lab_state', {});
    expect(pub.courses.wed).toMatchObject({ joined: 0, students: 3 });
    await call('lab_admin_account_delete', { pw: PW, name: '巴老' });
    await expect(crowd()).resolves.toEqual([]);
  });
});

describe('誰要跳', () => {
  const p = (n: number, bet?: number, group?: string): CrowdPerson => ({ n, face: null, bet, group, amount: bet && 10 * W });

  it('打開畫面以前投的不算，之後流水號變大才跳；剛登入的人第一筆也算', () => {
    const a = nextCrowd(null, [p(1, 5, '第1組'), p(2)], 0);
    expect(a.acts.size).toBe(0);
    const b = nextCrowd(a, [p(1, 5, '第1組'), p(2, 7, '第2組'), p(3, 8, '第3組')], 1000);
    expect([...b.acts.keys()]).toEqual([2, 3]);
    expect(b.acts.get(2)).toMatchObject({ bet: 7, group: '第2組', amount: 10 * W, pop: true });
    // 就在旁邊：只跳人，泡泡不疊在一起
    expect(b.acts.get(3)?.pop).toBe(false);
    const c = nextCrowd(b, [p(1, 9, '第1組'), p(2, 7, '第2組'), p(3, 8, '第3組')], 1000 + CROWD_MS);
    expect(c.acts.get(1)?.pop).toBe(true);
    expect(c.acts.get(2)).toBe(b.acts.get(2));
  });

  it('撤回、剛進暗盤（流水號變小）不會跳，暗盤裡投了才跳', () => {
    const a = nextCrowd(null, [p(1, 5, '第1組')], 0);
    const b = nextCrowd(a, [{ n: 1 }], 1);
    expect(b.acts.size).toBe(0);
    expect(b.people[0].face).toBeNull();
    const c = nextCrowd(b, [{ n: 1, bet: 6 }], 2);
    expect(c.acts.get(1)).toMatchObject({ bet: 6, group: undefined, amount: undefined });
  });

  it('整批換人（重來、換場次）時不會全部一起跳', () => {
    const a = nextCrowd(null, [p(1, 5)], 0);
    expect(nextCrowd(a, [p(11, 20), p(12, 21)], 1).acts.size).toBe(0);
  });

  it('先排前排，24 個站滿才有後排；超過 48 個還是兩排', () => {
    const of = (n: number) => crowdRows(Array.from({ length: n }, (_, i) => i));
    expect(of(24)).toMatchObject({ cols: 24, back: [] });
    expect(of(30).back).toHaveLength(6);
    expect(of(70)).toMatchObject({ cols: 35 });
    expect(of(70).back).toHaveLength(35);
  });

  it('大頭記到哪一號：中間有人還沒有，就從那個人重拿', () => {
    expect(facesSeen([])).toBe(0);
    expect(facesSeen([p(3), p(7)])).toBe(7);
    expect(facesSeen([p(3), { n: 5 }, p(7)])).toBe(4);
  });
});
