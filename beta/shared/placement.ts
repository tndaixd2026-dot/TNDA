// 1/14 當天的道具擺位：一組一份，同組的人都能填、都能改。
// 位置在 3D 預演頁的 2D 圖上擺（ui/PlacePlan.tsx 用 iframe 打開），存的是那一頁的代碼和它翻成的文字。
import { splitGroupLabel } from './roster.ts';
import { taipeiDateTime } from './score.ts';
import { COURSE_SHORT, type CourseId } from './types.ts';

export interface PlacementForm {
  /** 3D 預演頁的擺位代碼，例如 2-0y1p6；圖打不開、改用文字寫的時候是 null */
  code: string | null;
  /** 代碼翻成的文字，一樣道具一行 */
  lines: string[];
  /** 用文字寫的擺位（圖打不開才用） */
  place: string;
  /** 自己帶的道具 */
  own: string;
  /** 要跟助教說的事 */
  note: string;
}
export interface PlacementSaved extends PlacementForm {
  by: string;
  at: number;
}
export interface PlacementCourse {
  course: CourseId;
  group: string;
  /** 3D 預演頁上的代號，例如 vsai-4；組名看不出是第幾組時是 null */
  stage: string | null;
  saved: (PlacementSaved & { mine: boolean }) | null;
}
/** lab_placement、lab_placement_save */
export interface PlacementState {
  /** 還在收（助教沒有關掉） */
  open: boolean;
  courses: PlacementCourse[];
}
/** 填的時候有組員先存了一份 */
export interface PlacementConflict {
  conflict: true;
  state: PlacementState;
}

/** 代號 → 代碼：3D 預演頁照這個擺（頁面裡的 window.PICKED） */
export type PlacementCodes = Record<string, string>;

export interface AdminPlacementGroup {
  course: CourseId;
  group: string;
  stage: string | null;
  saved: PlacementSaved | null;
  /** 每存一次一筆，新的在前面，最多 20 筆 */
  log: PlacementSaved[];
}
/** lab_admin_placement */
export interface AdminPlacement {
  open: boolean;
  codes: PlacementCodes;
  groups: AdminPlacementGroup[];
}

export const PLACEMENT_MAX = 500;

export const emptyPlacement = (): PlacementForm => ({ code: null, lines: [], place: '', own: '', note: '' });
export const placementForm = (s: PlacementForm | null): PlacementForm => (s ? { code: s.code, lines: s.lines, place: s.place, own: s.own, note: s.note } : emptyPlacement());

/** 內容一不一樣。頭尾的空白不算：資料庫存的時候會去掉 */
export const samePlacement = (a: PlacementForm, b: PlacementForm): boolean => {
  const key = (f: PlacementForm) => JSON.stringify([f.code, f.lines, f.place.trim(), f.own.trim(), f.note.trim()]);
  return key(a) === key(b);
};

/** 道具放哪裡：照圖擺的是一樣一行，用文字寫的就是那一段 */
export const placeLines = (f: PlacementForm): string[] => (f.code !== null ? f.lines : f.place.split('\n').filter((x) => x.trim()));

/** 3D 預演頁上，學生自己帶來的東西叫這個名字 */
const OWN_LINE = '自備道具：';
/** 圖上有沒有放自備道具：和「自己帶的道具」要對得起來，助教才知道是什麼、放哪裡 */
export const ownOnPlan = (f: PlacementForm): boolean => f.code !== null && f.lines.some((x) => x.startsWith(OWN_LINE));
/** 圖上只有自備道具（只用 LED 牆的組）：沒有要帶就選「不用另外擺道具」，不是把道具拿掉 */
export const onlyOwnOnPlan = (f: PlacementForm): boolean => ownOnPlan(f) && f.lines.every((x) => x.startsWith(OWN_LINE) || x.startsWith('擺法：'));

/** 給助教貼到群組的文字 */
export function placementText(groups: AdminPlacementGroup[]): string {
  const done = groups.filter((g) => g.saved).length;
  const out = [`道具擺位（${done}/${groups.length} 組填好了）`];
  for (const g of groups) {
    const { short, nick } = splitGroupLabel(g.group);
    out.push('', `${COURSE_SHORT[g.course]} ${short} ${nick}`.trim());
    if (!g.saved) {
      out.push('還沒填');
      continue;
    }
    out.push(...placeLines(g.saved), `自己帶的道具：${g.saved.own.replace(/\n+/g, '、') || '沒有'}`);
    if (g.saved.note) out.push(`補充：${g.saved.note.replace(/\n+/g, '、')}`);
    out.push(`${g.saved.by} ${taipeiDateTime(g.saved.at)} 填`);
  }
  return out.join('\n');
}
