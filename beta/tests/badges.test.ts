import { describe, expect, it } from 'vitest';
import { badgesCsv, freeGuestNames, GUEST_NAMES, parseBadges } from '../shared/badges.ts';
import type { AdminAccount, Role } from '../shared/types.ts';

const acc = (name: string, role: Role, pin: string | null = null): AdminAccount => ({ name, role, pin, hasPassword: true, locked: false, fails: 0, loggedIn: false, keeper: false });

describe('名牌帳號', () => {
  it('每行一個名字，可以自己指定 4 碼；重複、不是 4 碼數字會說是哪一行', () => {
    expect(parseBadges(' 巴菲特 \r\n\n郭台銘, 2317\n王小美\t0926\n')).toEqual({
      entries: [{ name: '巴菲特' }, { name: '郭台銘', password: '2317' }, { name: '王小美', password: '0926' }], errors: [] });
    expect(parseBadges('巴菲特\n巴菲特\n庫克, AAPL\n, 1234').errors).toEqual(['第 2 行：「巴菲特」重複了', '第 3 行：「庫克」的密碼要是 4 碼數字', '第 4 行沒有名字']);
  });

  it('建議的暱稱沒有重複、手機上好打；已經有帳號的不再建議', () => {
    expect(new Set(GUEST_NAMES).size).toBe(GUEST_NAMES.length);
    for (const n of GUEST_NAMES) expect(n).toMatch(/^[\u4e00-\u9fff]{2,5}$/);
    expect(freeGuestNames({ accounts: [acc('巴菲特', 'guest'), acc('郭台銘', 'student')] }, 2)).toEqual(['祖克柏', '黃仁勳']);
  });

  it('清單一張名牌一列；學生只印說明、兩堂都修只有一張；開頭是 = 的名字不會變成公式', () => {
    const csv = badgesCsv({
      accounts: [acc('甲', 'student'), acc('陳業師', 'mentor', '4021'), acc('=1+1', 'guest', '7788'), acc('新來賓', 'guest')],
      roster: [{ name: '甲', course: 'wed', group: '第1組' }, { name: '甲', course: 'thu', group: '第2組' }],
    });
    expect(csv.startsWith('\ufeff')).toBe(true);
    expect(csv.slice(1).trim().split('\n')).toEqual([
      '身分,名字,背面的密碼,課堂和組別', '學生,甲,密碼是你的生日 4 碼,VSAI 第1組；跨域 第2組', '業師,陳業師,4021,', "來賓,'=1+1,7788,", '來賓,新來賓,還沒有密碼,']);
  });
});
