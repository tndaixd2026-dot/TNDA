// 得獎信封和卡片上的字。後台清單、助理手機、大螢幕的卡片都用這裡的寫法，和印出來的卡片對得起來。
import { splitGroupLabel } from './roster.ts';
import { COURSE_SHORT, type CourseId, type Envelope } from './types.ts';

/** 每一張卡片一行：「VSAI 第4組 雨聲電台」；股神獎是「VSAI 第4組 王小明」 */
export function cardLines(c: CourseId, e: Pick<Envelope, 'award' | 'winners' | 'from'>): string[] {
  return e.winners.map((w, i) => {
    const { short, nick } = splitGroupLabel(e.award === 'stockgod' ? (e.from?.[i] ?? '') : w);
    return [COURSE_SHORT[c], short, e.award === 'stockgod' ? w : nick].filter(Boolean).join(' ');
  });
}

/** 幾個字寬：英文、數字算 0.6 個，「」算半個 */
export const wide = (s: string): number =>
  [...s].reduce((n, ch) => n + ('「」'.includes(ch) ? 0.5 : ch.charCodeAt(0) < 0x2e80 ? 0.6 : 1), 0);

/** 名字的字級（和紙本一樣用公釐）。w、h 是可以用的寬和高 */
export function nameSize(text: string, w: number, h: number): number {
  const lines = text.split('\n');
  const size = Math.min(w / Math.max(...lines.map(wide)), h / lines.length / 1.1, 54);
  return Math.max(9, Math.floor(size * 2) / 2);
}

// 換行的地方：後一行不要用這些字開頭，前一行不要停在這些字
const NO_START = /^[的了嗎呢吧啊喔們得地著過、，。！？」』）]/;
const NO_END = /[就都也才還又再很太最不沒要會能可被把給讓和與跟在是「『（]$/;

const NUMBER = /^[一二兩三四五六七八九十百千萬億]+$/;

/** 斷成一個一個的詞，「三千六百萬」這種數字不拆開；太舊的瀏覽器就一個字一個字，英文不拆開 */
function words(text: string): string[] {
  const list =
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? Array.from(new Intl.Segmenter('zh-Hant', { granularity: 'word' }).segment(text), (s) => s.segment)
      : (text.match(/[\x21-\x7e]+|[^\x21-\x7e]/g) ?? []);
  return list.reduce<string[]>((out, w) => {
    const last = out[out.length - 1];
    if (last && NUMBER.test(last) && NUMBER.test(w)) out[out.length - 1] = last + w;
    else out.push(w);
    return out;
  }, []);
}

/** 超過 7 個字的名字分成兩行，字才夠大：挑字級最大的斷點，一樣大就挑兩行差不多長的 */
export function breakName(text: string, w: number, h: number): string {
  if (text.includes('\n') || wide(text) <= 7) return text;
  const parts = words(text);
  let best = text;
  let size = nameSize(text, w, h);
  let gap = Infinity;
  for (let i = 1; i < parts.length; i++) {
    const a = parts.slice(0, i).join('').trim();
    const b = parts.slice(i).join('').trim();
    if (!a || !b || NO_START.test(b) || NO_END.test(a)) continue;
    const s = nameSize(`${a}\n${b}`, w, h);
    const g = Math.abs(wide(a) - wide(b));
    if (s > size || (s === size && best !== text && g < gap)) {
      best = `${a}\n${b}`;
      size = s;
      gap = g;
    }
  }
  return best;
}
