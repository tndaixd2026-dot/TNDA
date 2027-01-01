// 得獎影片的檔名和組別怎麼對。檔案只存在場控電腦（src/ui/films.ts）。
import { groupNumber, parseChineseNumber } from './roster.ts';
import type { CourseId } from './types.ts';

/** 「wed-3」：VSAI 第 3 組。組名沒有組號的對不到影片 */
export function filmOfGroup(course: CourseId, group: string): string | null {
  const n = groupNumber(group);
  return n === null ? null : `${course}-${n}`;
}

/** 檔名要有哪一堂（vsai、kuayu、跨域）和第幾組：vsai-3.mp4、kuayu-7.mp4、「基本版-跨域第七組-….mp4」。看不出來回傳 null */
export function filmOfFile(name: string): string | null {
  const m = /vsai|kuayu|跨域/.exec((name = name.normalize('NFKC').toLowerCase()));
  if (!m) return null;
  const rest = name.slice(m.index + m[0].length);
  const num = (/第\s*([0-9]+|[一二兩三四五六七八九十]+)\s*組/.exec(rest) ?? /^[\s_-]*([0-9]+)/.exec(rest))?.[1];
  const n = num && (/^[0-9]/.test(num) ? Number(num) : parseChineseNumber(num));
  return n ? `${m[0] === 'vsai' ? 'wed' : 'thu'}-${n}` : null;
}
