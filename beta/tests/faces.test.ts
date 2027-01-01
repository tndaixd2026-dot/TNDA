// 名牌上的像素大頭：整批換、只給本人看自己的、股神公布後大螢幕才拿得到
import { describe, expect, it } from 'vitest';
import type { Results } from '../shared/types.ts';
import { account, adminResults, call, invest, login, phase, PW, useInvestServer, W, db, type Err } from './kit.ts';

useInvestServer();

const png = (s: string) => `data:image/png;base64,${Buffer.from(s).toString('base64')}`;
type Saved = { saved: number; unknown: string[]; missing: string[] } & Err;
const save = (faces: unknown, pw = PW) => call<Saved>('lab_admin_faces_save', { pw, faces });
const faceOf = async (token: string) => (await call<{ face: string | null } & Err>('lab_face', { token })).face;
const godFaces = () => call<Record<string, string>>('lab_god_faces', {});

describe('名牌大頭', () => {
  it('放上來以後本人看得到自己的；沒有大頭的人是 null；沒登入拿不到', async () => {
    const guest = await account('巴老', 'guest');
    const r = await save({ 甲: png('a'), ' 巴老 ': png('b'), 沒有這個人: png('c') });
    expect(r).toMatchObject({ saved: 2, unknown: ['沒有這個人'] });
    expect(r.missing).toContain('乙');
    expect(r.missing).not.toContain('甲');
    await expect(faceOf((await login('甲')).token!)).resolves.toBe(png('a'));
    await expect(faceOf(guest)).resolves.toBe(png('b'));
    await expect(faceOf((await login('乙')).token!)).resolves.toBeNull();
    expect((await call<Err>('lab_face', { token: 'x' })).error).toBe('bad_session');
  });

  it('再放一次是整批換掉；格式不對、密碼不對都不會動到原本的', async () => {
    await save({ 甲: png('a'), 乙: png('b') });
    expect((await save({ 甲: png('a') }, '不對')).error).toBe('unauthorized');
    for (const bad of [null, [], { 甲: 'https://example.com/a.png' }, { 甲: 3 }, { 甲: `data:image/png;base64,${'A'.repeat(12001)}` }, { 甲: `${png('a')}" onerror="x` }]) {
      expect((await save(bad)).error).toBe('bad_face');
    }
    const a = (await login('甲')).token!;
    const b = (await login('乙')).token!;
    await expect(faceOf(a)).resolves.toBe(png('a'));
    expect((await save({ 甲: png('a2') })).saved).toBe(1);
    await expect(faceOf(a)).resolves.toBe(png('a2'));
    await expect(faceOf(b)).resolves.toBeNull();
  });

  it('大螢幕公布股神獎以後才拿得到得主的大頭，其他人的拿不到', async () => {
    await save({ 甲: png('a'), 乙: png('b'), 丙: png('c') });
    await phase('wed', 'open');
    await invest('乙', '第1組', 100 * W);
    await phase('wed', 'close');
    const gods = (await adminResults('wed') as Results).stockGods;
    expect(gods).toEqual(['乙']);
    await expect(godFaces()).resolves.toEqual({});
    await db.pg.query("update lab.course set revealed = true where course = 'wed'");
    await expect(godFaces()).resolves.toEqual({});
    await db.pg.query("update lab.course set god_revealed = true where course = 'wed'");
    await expect(godFaces()).resolves.toEqual({ 乙: png('b') });
  });
});
