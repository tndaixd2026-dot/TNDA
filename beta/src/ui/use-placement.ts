// 道具擺位的資料：放在分頁之外（Home.tsx 的 StudentPages），組員存好以後兩秒內就會更新。
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { placementForm, type PlacementConflict, type PlacementCourse, type PlacementForm, type PlacementState } from '../../shared/placement.ts';
import type { CourseId, PublicState } from '../../shared/types.ts';
import { ApiError, rpc, storageGet, storageSet } from '../api.ts';

export interface PlacementApi {
  data: PlacementState | null;
  failed: boolean;
  refresh: () => Promise<void>;
  /** base：打開時看到的那一份的時間。有組員先存了就回傳 conflict，內容不會被蓋掉 */
  save: (course: CourseId, form: PlacementForm, base: number) => Promise<'saved' | 'conflict'>;
}

export function usePlacement(token: string, pub: PublicState, onLogout: (msg?: string) => void): PlacementApi {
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

  // 有人存了、助教開關了：重新問一次。問不到就每 5 秒再試
  const { placementAt, placementOpen } = pub.event;
  useEffect(() => void refresh(), [refresh, placementAt, placementOpen]);
  useEffect(() => {
    if (!failed) return;
    const again = setInterval(() => void refresh(), 5000);
    return () => clearInterval(again);
  }, [failed, refresh]);

  const save = useCallback(
    async (course: CourseId, form: PlacementForm, base: number) => {
      try {
        const r = await rpc<PlacementState | PlacementConflict>('lab_placement_save', { token, course, form, base });
        const id = ++seq.current;
        if ('conflict' in r) {
          take(id, r.state);
          return 'conflict';
        }
        take(id, r);
        return 'saved';
      } catch (err) {
        guard(err);
        if (err instanceof ApiError && err.code === 'placement_closed') void refresh();
        throw err;
      }
    },
    [token, refresh],
  );
  return { data, failed, refresh, save };
}

/** 填到一半的內容留在這台裝置：不小心關掉、重新整理後可以接著填 */
interface Draft {
  form: PlacementForm;
  base: number;
}
const draftKey = (name: string, c: PlacementCourse) => `lab.placement:${name}:${c.course}:${c.group}`;
export const baseOf = (c: PlacementCourse) => c.saved?.at ?? 0;

export function readDraft(name: string, c: PlacementCourse): PlacementForm | null {
  try {
    const d = JSON.parse(storageGet(draftKey(name, c)) ?? 'null') as Draft | null;
    // 之後有人存過新的一份：舊的草稿就不要了
    return d && d.base === baseOf(c) && typeof d.form?.own === 'string' ? { ...placementForm(null), ...d.form } : null;
  } catch {
    return null;
  }
}
export function writeDraft(name: string, c: PlacementCourse, base: number, form: PlacementForm | null) {
  storageSet(draftKey(name, c), form ? JSON.stringify({ form, base } satisfies Draft) : null);
}
