// 1/14 當天的作品名稱和道具擺位：一組一份，同組的人都能填、都能改。
// 位置在 3D 預演頁的 2D 圖上擺（ui/PlacePlan.tsx 用 iframe 打開），存的是那一頁的代碼和它翻成的文字。
import { splitGroupLabel } from './roster.ts';
import { taipeiDateTime } from './score.ts';
import { COURSE_SHORT, type CourseId } from './types.ts';

export interface PlacementForm {
  /** 作品名稱；還沒決定是空字串 */
  work: string;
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
  /** 這一組交過的檔案上看到的作品名稱：先帶進欄位讓他們確認；沒有是空字串 */
  hint: string;
  saved: (PlacementSaved & { mine: boolean }) | null;
}
/** lab_placement、lab_placement_save */
export interface PlacementState {
  /** 還在收（助教沒有關掉、還沒到截止時間） */
  open: boolean;
  /** 截止時間；沒有設定是 null */
  closeAt: number | null;
  courses: PlacementCourse[];
}
/** 現在還能不能填：資料是剛剛拿的，截止時間要對現在的時鐘 */
export const placementOpenAt = (p: { open: boolean; closeAt: number | null }, now: number): boolean => p.open && (p.closeAt === null || now < p.closeAt);
/** 填的時候有組員先存了一份 */
export interface PlacementConflict {
  conflict: true;
  state: PlacementState;
}

/** 代號 → 代碼：3D 預演頁照這個擺（頁面裡的 window.PICKED） */
export type PlacementCodes = Record<string, string>;
/** 代號 → 存好的作品名稱：3D 預演頁的名稱照這個（頁面裡的 window.WORKS）；沒有填的組不列 */
export type PlacementWorks = Record<string, string>;
/** 頁面打開前先放好的設定 */
export const pageGlobals = (p: { picks?: PlacementCodes; works?: PlacementWorks }) => ({ PICKED: p.picks ?? {}, WORKS: p.works ?? {} });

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
  closeAt: number | null;
  /** 資料庫的時間 */
  now: number;
  codes: PlacementCodes;
  works: PlacementWorks;
  groups: AdminPlacementGroup[];
}

export const PLACEMENT_MAX = 500;
export const WORK_MAX = 30;

export const emptyPlacement = (): PlacementForm => ({ work: '', code: null, lines: [], place: '', own: '', note: '' });
export const placementForm = (s: PlacementForm | null): PlacementForm => (s ? { work: s.work, code: s.code, lines: s.lines, place: s.place, own: s.own, note: s.note } : emptyPlacement());
/** 打開填寫時的內容：還沒有作品名稱就先帶入交過的檔案上的那一個，讓他們確認 */
export const openingForm = (c: Pick<PlacementCourse, 'saved' | 'hint'>): PlacementForm => {
  const form = placementForm(c.saved);
  return form.work ? form : { ...form, work: c.hint };
};
/** 和資料庫的 lab.clean_work 一樣：一行，外面自己加的《》拿掉 */
export const cleanWork = (s: string): string => s.replace(/\s+/g, ' ').trim().replace(/^《(.*)》$/, '$1').trim();

/** 內容一不一樣。頭尾的空白不算：資料庫存的時候會去掉 */
export const samePlacement = (a: PlacementForm, b: PlacementForm): boolean => {
  const key = (f: PlacementForm) => JSON.stringify([cleanWork(f.work), f.code, f.lines, f.place.trim(), f.own.trim(), f.note.trim()]);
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

/** 道具填好了，還沒寫作品名稱 */
export const lacksWork = (g: { saved: PlacementForm | null }): boolean => g.saved !== null && !g.saved.work;

/** 給助教貼到群組的文字 */
export function placementText(groups: AdminPlacementGroup[]): string {
  const done = groups.filter((g) => g.saved).length;
  const out = [`作品名稱和道具擺位（${done}/${groups.length} 組填好了）`];
  for (const g of groups) {
    const { short, nick } = splitGroupLabel(g.group);
    out.push('', `${COURSE_SHORT[g.course]} ${short} ${nick}`.trim());
    if (!g.saved) {
      out.push('還沒填');
      continue;
    }
    out.push(`作品名稱：${g.saved.work || '還沒寫'}`, ...placeLines(g.saved), `自己帶的道具：${g.saved.own.replace(/\n+/g, '、') || '沒有'}`);
    if (g.saved.note) out.push(`補充：${g.saved.note.replace(/\n+/g, '、')}`);
    out.push(`${g.saved.by} ${taipeiDateTime(g.saved.at)} 填`);
  }
  return out.join('\n');
}
