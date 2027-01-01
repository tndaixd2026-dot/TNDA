// 截止時間的寫法和輸入，一律台灣時間（不受裝置時區影響）。
import { taipeiDateTime } from '../../shared/score.ts';

export const DAY_MS = 86_400_000;
/** 延長的上限（2099 年）：避免年份打錯 */
export const MAX_TIME = 4_102_444_800_000;
const TAIPEI = 8 * 3_600_000;

/** 剛好是半夜 12 點時，寫成前一天的 23:59，不會看錯天 */
export const shownTime = (t: number) => ((t + TAIPEI) % DAY_MS === 0 ? t - 60_000 : t);
/** 「1/12 23:59」 */
export const deadlineText = (t: number) => taipeiDateTime(shownTime(t));
/** 加上星期：「1/11（一）12:00」 */
export function deadlineDay(t: number): string {
  const [day, time] = deadlineText(t).split(' ');
  return `${day}（${'日一二三四五六'[new Date(shownTime(t) + TAIPEI).getUTCDay()]}）${time}`;
}
/** 毫秒 ⇄ datetime-local 的文字 */
export function toLocalInput(t: number): string {
  return new Date(t + TAIPEI).toISOString().slice(0, 16);
}
export function fromLocalInput(s: string): number {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) ? Date.parse(`${s.slice(0, 16)}:00+08:00`) : NaN;
}
