// 道具擺位的資料：放在分頁之外（Home.tsx 的 StudentPages），組員存好以後兩秒內就會更新。
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { emptyPlacement, openingForm, placementForm, samePlacement, type PlacementConflict, type PlacementCourse, type PlacementForm, type PlacementState } from '../../shared/placement.ts';
import { COURSE_IDS, type MeState, type PublicState } from '../../shared/types.ts';
import { ApiError, rpc, storageGet, storageSet } from '../api.ts';

export interface PlacementApi {
  data: PlacementState | null;
  failed: boolean;
  refresh: () => Promise<void>;
  /** opened：打開時是哪一組；base：打開時看到的那一份的時間。有組員先存了就回傳 conflict，內容不會被蓋掉 */
  save: (opened: PlacementCourse, form: PlacementForm, base: number) => Promise<'saved' | 'conflict'>;
}

export function usePlacement(token: string, pub: PublicState, me: MeState, onLogout: (msg?: string) => void): PlacementApi {
  const [data, setData] = useState<PlacementState | null>(null);
  const [failed, setFailed] = useState(false);
  // 比最後一次採用的還早送出的查詢是舊的，不採用
  const seq = useRef(0);
  const applied = useRef(0);
  const out = useRef(onLogout);
  out.current = onLogout;
  const take = (id: number, next: PlacementState) => {
    if (id < applied.current) return;
    applied.current = id;
    setData(next);
    setFailed(false);
  };
  const guard = (err: unknown) => {
    if (err instanceof ApiError && err.code === 'bad_session') out.current(err.message);
  };

  const refresh = useCallback(async () => {
    const id = ++seq.current;
    try {
      take(id, await rpc<PlacementState>('lab_placement', { token }));
    } catch (err) {
      guard(err);
      setFailed(true);
    }
  }, [token]);

  // 有人存了、助教開關了或改了截止時間、自己被換到別組：重新問一次。問不到就每 5 秒再試
  const { placementAt, placementOpen, placementCloseAt } = pub.event;
  const groups = COURSE_IDS.map((c) => me.courses[c]?.group ?? '').join('|');
  useEffect(() => void refresh(), [refresh, placementAt, placementOpen, placementCloseAt, groups]);
  useEffect(() => {
    if (!failed) return;
    const again = setInterval(() => void refresh(), 5000);
    return () => clearInterval(again);
  }, [failed, refresh]);

  const save = useCallback(
    async (opened: PlacementCourse, form: PlacementForm, base: number) => {
      try {
        const r = await rpc<PlacementState | PlacementConflict>('lab_placement_save', { token, course: opened.course, form: { ...form, group: opened.group }, base });
        const id = ++seq.current;
        if ('conflict' in r) {
          take(id, r.state);
          return 'conflict';
        }
        take(id, r);
        return 'saved';
      } catch (err) {
        guard(err);
        if (err instanceof ApiError && (err.code === 'placement_closed' || err.code === 'group_moved')) void refresh();
        throw err;
      }
    },
    [token, refresh],
  );
  return { data, failed, refresh, save };
}

/** 填到一半的內容留在這台裝置：不小心關掉、重新整理後可以接著填 */
export interface Draft {
  form: PlacementForm;
  /** 開始填的時候看到的那一份 */
  base: number;
  /** 換成圖之前寫的文字、換成文字之前的擺位代碼：反悔時拿得回來 */
  wrote?: string;
  plan?: string;
}
export const baseOf = (c: PlacementCourse) => c.saved?.at ?? 0;
/** 是不是同一組：只改組名（還是同一個組號）不算換組 */
export const sameGroup = (c: PlacementCourse) => `${c.course}:${c.stage ?? c.group}`;
const draftKey = (name: string, c: PlacementCourse) => `lab.placement:${name}:${sameGroup(c)}`;

/** 之後有組員存了新的一份也留著：打開接著改，儲存時會再問要留哪一份 */
export function readDraft(name: string, c: PlacementCourse): Draft | null {
  try {
    const d = JSON.parse(storageGet(draftKey(name, c)) ?? 'null') as Draft | null;
    if (!d || typeof d.form?.own !== 'string' || typeof d.base !== 'number') return null;
    // 改版前留下的草稿沒有作品名稱：用存好的那一個；還沒有人存過就照樣先帶入
    const old = typeof d.form.work !== 'string';
    const form = { ...emptyPlacement(), ...d.form, ...(old && { work: c.saved?.work ?? '' }) };
    // 和現在存好的一樣（送出去了，只是沒收到回覆）就不用再留
    if (c.saved && samePlacement(form, placementForm(c.saved))) {
      writeDraft(name, c, null);
      return null;
    }
    if (old) form.work = openingForm(c).work;
    return { form, base: d.base, wrote: typeof d.wrote === 'string' ? d.wrote : undefined, plan: typeof d.plan === 'string' ? d.plan : undefined };
  } catch {
    return null;
  }
}
export function writeDraft(name: string, c: PlacementCourse, draft: Draft | null) {
  storageSet(draftKey(name, c), draft && JSON.stringify(draft));
}
