// 業師評分的資料：自己的分數（含還沒送出去的）、儲存狀態。
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { CourseId } from '../shared/types.ts';
import type { JudgeSaved, JudgeState, ScoreItem, ScoreValues } from '../shared/score.ts';
import { EMPTY_SCORE } from '../shared/score.ts';
import { ApiError, rpc, storageGet, storageSet } from './api.ts';
import { SaveQueue } from './save-queue.ts';

export interface Judge {
  state: JudgeState | null;
  /** 這一組的分數（還沒送出去的改動也算） */
  scoreOf: (course: CourseId, group: string) => ScoreValues;
  save: (course: CourseId, group: string, item: ScoreItem, value: number | null) => void;
  /** 還有幾筆沒存到伺服器 */
  pending: number;
  /** saved＝都存好了；saving＝正在存；offline＝連不上，會自動重送 */
  status: 'saved' | 'saving' | 'offline';
}

/**
 * - name：登入的業師姓名（佇列依姓名分開存，換人登入不會送錯）
 * - phaseKey：盤況有變（封盤、重新開放）就重抓
 */
export function useJudge(opts: { token: string; name: string; phaseKey: string; onError: (message: string) => void; onSession: (message: string) => void }): Judge {
  const { token, name, phaseKey } = opts;
  const [state, setState] = useState<JudgeState | null>(null);
  const [, bump] = useState(0);
  const cb = useRef(opts);
  cb.current = opts;
  // 比最後一次存檔還早送出的查詢，回來時丟掉：不然剛存好的分數會閃回舊的
  const epoch = useRef(0);

  const refresh = useCallback(async () => {
    const at = epoch.current;
    try {
      const next = await rpc<JudgeState>('lab_judge', { token });
      if (at === epoch.current) setState(next);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'bad_session') cb.current.onSession(err.message);
    }
  }, [token]);

  const queue = useMemo(
    () =>
      new SaveQueue({
        load: () => storageGet(`lab.scores.${name}`),
        store: (v) => storageSet(`lab.scores.${name}`, v),
        onChange: () => bump((n) => n + 1),
        send: async (p) => {
          try {
            const r = await rpc<JudgeSaved>('lab_judge_save', { token, course: p.course, grp: p.group, item: p.item, value: p.value });
            epoch.current++;
            setState((s) =>
              s ? { ...s, courses: { ...s.courses, [r.course]: { ...s.courses[r.course], scores: { ...s.courses[r.course].scores, [r.group]: r.score } } } } : s,
            );
            return 'ok';
          } catch (err) {
            if (!(err instanceof ApiError)) return 'retry';
            // 連不上、伺服器忙：留著再送。登入失效：也留著，重新登入後會補送
            if (err.status === 0 || err.status >= 500 || err.status === 429) return 'retry';
            if (err.code === 'bad_session') {
              cb.current.onSession(err.message);
              return 'retry';
            }
            cb.current.onError(err.message);
            void refresh();
            return 'reject';
          }
        },
      }),
    [token, name],
  );

  useEffect(() => {
    void refresh();
    // 開兩台裝置時互相看得到
    const id = setInterval(() => {
      if (document.visibilityState === 'visible' && queue.size === 0) void refresh();
    }, 10_000);
    const onBack = () => {
      queue.kick();
      void refresh();
    };
    queue.kick();
    window.addEventListener('online', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      clearInterval(id);
      window.removeEventListener('online', onBack);
      document.removeEventListener('visibilitychange', onBack);
      queue.stop();
    };
  }, [queue, refresh]);

  useEffect(() => {
    void refresh();
  }, [phaseKey]);

  const scoreOf = (course: CourseId, group: string): ScoreValues => {
    const s = state?.courses[course].scores[group] ?? EMPTY_SCORE;
    const pick = (item: ScoreItem) => {
      const p = queue.peek(course, group, item);
      return p === undefined ? s[item] : p;
    };
    return { creative: pick('creative'), visual: pick('visual'), experience: pick('experience') };
  };

  return {
    state,
    scoreOf,
    save: (course, group, item, value) => queue.push({ course, group, item, value }),
    pending: queue.size,
    status: queue.size === 0 ? 'saved' : queue.offline ? 'offline' : 'saving',
  };
}
