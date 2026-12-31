// 名牌帳號：正面是名字，背面是登入用的密碼。學生的密碼是生日四碼，背面只印說明，不印數字。
import { COURSE_IDS, COURSE_SHORT, ROLE_LABEL, type AdminOverview, type Role } from './types.ts';
import { nameKey, normalizeName } from './roster.ts';

/** 名牌帳號的四種身分（學生跟著名單走，另外處理） */
export const BADGE_ROLES = ['mentor', 'teacher', 'staff', 'guest'] as const satisfies readonly Role[];
export type BadgeRole = (typeof BADGE_ROLES)[number];

export const STUDENT_BACK = '密碼是你的生日 4 碼';

/** 來賓名牌的建議暱稱：投資界、科技業的名人。都用短的中文名字，手機上好打 */
export const GUEST_NAMES = [
  '巴菲特', '郭台銘', '祖克柏', '黃仁勳', '張忠謀', '蘇姿丰', '比爾蓋茲', '孫正義', '庫克', '納德拉',
  '貝佐斯', '馬斯克', '查理蒙格', '彼得林區', '索羅斯', '達利歐', '凱西伍德', '李嘉誠', '馬雲', '林百里',
] as const;

export interface BadgeEntry {
  name: string;
  password?: string;
}

/** 每行一個名字；想自己指定密碼就寫「名字, 1234」 */
export function parseBadges(text: string): { entries: BadgeEntry[]; errors: string[] } {
  const entries: BadgeEntry[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((line, i) => {
    const [rawName = '', rawPw = ''] = line.split(/[\t,，]/).map((s) => normalizeName(s));
    if (!rawName && !rawPw) return;
    if (!rawName) return void errors.push(`第 ${i + 1} 行沒有名字`);
    if (seen.has(nameKey(rawName))) return void errors.push(`第 ${i + 1} 行：「${rawName}」重複了`);
    seen.add(nameKey(rawName));
    // 手機登入時只會跳出數字鍵盤，所以自己指定的也要是 4 碼數字
    if (rawPw && !/^\d{4}$/.test(rawPw)) return void errors.push(`第 ${i + 1} 行：「${rawName}」的密碼要是 4 碼數字`);
    entries.push(rawPw ? { name: rawName, password: rawPw } : { name: rawName });
  });
  return { entries, errors };
}

/** 還沒用到的建議暱稱（已經有帳號、或和名單上的人同名的跳過） */
export function freeGuestNames(ov: Pick<AdminOverview, 'accounts'>, n: number): string[] {
  const used = new Set(ov.accounts.map((a) => nameKey(a.name)));
  return GUEST_NAMES.filter((x) => !used.has(nameKey(x))).slice(0, n);
}

function cell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 印名牌用的清單：一張名牌一列。兩堂都修的學生只有一張 */
export function badgesCsv(ov: Pick<AdminOverview, 'accounts' | 'roster'>): string {
  const rows = [['身分', '名字', '背面的密碼', '課堂和組別']];
  for (const a of ov.accounts.filter((x) => x.role === 'student')) {
    const groups = COURSE_IDS.flatMap((c) => ov.roster.filter((r) => r.course === c && nameKey(r.name) === nameKey(a.name)).map((r) => `${COURSE_SHORT[c]} ${r.group}`));
    rows.push([ROLE_LABEL.student, a.name, STUDENT_BACK, groups.join('；')]);
  }
  for (const role of BADGE_ROLES) {
    for (const a of ov.accounts.filter((x) => x.role === role)) rows.push([ROLE_LABEL[role], a.name, a.pin ?? '還沒有密碼', '']);
  }
  return '\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\n') + '\n';
}
