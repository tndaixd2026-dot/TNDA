// 得獎信封裡的卡片怎麼寫。後台清單、助理手機都用這裡的寫法，和印出來的卡片對得起來。
import { splitGroupLabel } from './roster.ts';
import { COURSE_SHORT, type CourseId, type Envelope } from './types.ts';

/** 每一張卡片一行：「VSAI 第4組 雨聲電台」；股神獎是「VSAI 第4組 王小明」 */
export function cardLines(c: CourseId, e: Pick<Envelope, 'award' | 'winners' | 'from'>): string[] {
  return e.winners.map((w, i) => {
    const { short, nick } = splitGroupLabel(e.award === 'stockgod' ? (e.from?.[i] ?? '') : w);
    return [COURSE_SHORT[c], short, e.award === 'stockgod' ? w : nick].filter(Boolean).join(' ');
  });
}
