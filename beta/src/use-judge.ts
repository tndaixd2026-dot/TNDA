// 業師評分的資料：自己的分數（含還沒送出去的）、儲存狀態、伺服器不收的分數。
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { CourseId } from '../shared/types.ts';
import type { JudgeSaved, JudgeState, Score, ScoreItem, ScoreValues } from '../shared/score.ts';
import { EMPTY_SCORE, weightedTotal } from '../shared/score.ts';
import { ApiError, rpc, storageGet, storageSet } from './api.ts';
import { cellKey, parseScores, SaveQueue, stringifyScores, type PendingScore } from './save-queue.ts';

export interface Judge {
  state: JudgeState | null;
  /** 這一組的分數（還沒送出去的改動也算） */
  scoreOf: (course: CourseId, group: string) => ScoreValues;
  save: (course: CourseId, group: string, item: ScoreItem, value: number | null) => void;
  /** 還有幾筆沒存到伺服器 */
  pending: number;
  /** saved＝都存好了；saving＝正在存；offline＝連不上，會自動重送 */
  status: 'saved' | 'saving' | 'offline';
  /** 登出前把剩下的送完；連不上或等太久就回傳 false */
  flush: () => Promise<boolean>;
}

const FLUSH_MS = 4000;
const setItem = (s: JudgeState, course: CourseId, group: string, score: Score): JudgeState => ({
  ...s,
  courses: { ...s.courses, [course]: { ...s.courses[course], scores: { ...s.courses[course].scores, [group]: score } } },
});

/**
 * - name：登入的業師姓名（佇列依姓名分開存，換人登入不會送錯）
 * - offset：伺服器時間 − 本機時間
 * - phaseKey：盤況有變（封盤、重新開放）就重抓
 * - onError：伺服器不收這一筆（封盤了、沒有請他評…），那一筆已經丟掉。code 是 old_round＝彩排時按的
 */
export function useJudge(opts: {
  token: string;
  name: string;
  offset: number;
  phaseKey: string;
  onError: (message: string, lost: PendingScore, code: string) => void;
  onSession: (message: string) => void;
}): Judge {
  const { token, name, phaseKey } = opts;
  const [state, setState] = useState<JudgeState | null>(null);
  const [, bump] = useState(0);
  const cb = useRef(opts);
  cb.current = opts;
  // 比最後一次存檔還早送出的查詢，回來時丟掉：不然剛存好的分數會閃回舊的
  const epoch = useRef(0);
  // 查詢也編號：比已經採用的還早送出的回應晚到時丟掉
  const sent = useRef(0);
  const applied = useRef(0);

  /** 重抓自己的分數；回傳抓到的（抓不到是 null） */
  const refresh = useCallback(async (): Promise<JudgeState | null> => {
    const at = epoch.current;
    const id = ++sent.current;
    try {
      const next = await rpc<JudgeState | null>('lab_judge', { token });
      // 現場 Wi-Fi 的登入頁之類的回應會變成 null，不能當成「沒有分數」
      if (!next?.courses) return null;
      if (at === epoch.current && id >= applied.current) {
        applied.current = id;
        setState(next);
      }
      return next;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'bad_session') cb.current.onSession(err.message);
      return null;
    }
  }, [token]);

  const key = `lab.scores.${name}`;
  const queue = useMemo(() => {
    const send = async (p: PendingScore, round = p.round): Promise<'ok' | 'retry' | 'reject'> => {
      try {
        // 沒有 at、round 的（舊版留下來的）就不帶，照一般的存法
        const r = await rpc<JudgeSaved>('lab_judge_save', { token, course: p.course, grp: p.group, item: p.item, value: p.value, at: p.at || undefined, round });
        // r.stale：另一台裝置後來改過，伺服器留著那個分數。這裡一樣換成伺服器的值
        epoch.current++;
        setState((s) => (s ? setItem(s, r.course, r.group, r.score) : s));
        return 'ok';
      } catch (err) {
        if (!(err instanceof ApiError)) return 'retry';
        // 連不上、伺服器忙、任何不是「規則不允許」的錯誤：留著再送，不能把分數丟掉
        // （規則不允許時，伺服器回 200＋錯誤代碼，rpc() 會把代碼放在 err.code）
        if (err.code === 'network' || err.code === 'server') return 'retry';
        // 登入失效：也留著，重新登入後會補送
        if (err.code === 'bad_session') {
          cb.current.onSession(err.message);
          return 'retry';
        }
        if (err.code === 'old_round') {
          // 正式評分剛開始、這台還不知道：開始之後才按的就是正式的分數，換成新的一輪再送
          const now = (await refresh())?.round;
          if (now && now !== round && p.at >= now) return send(p, now);
        } else void refresh();
        cb.current.onError(err.message, p, err.code);
        return 'reject';
      }
    };
    return new SaveQueue({
      load: () => storageGet(key),
      store: (v) => storageSet(key, v),
      onChange: () => bump((n) => n + 1),
      send: (p) => send(p),
      // 另一個分頁送完了：先照那個值顯示，再跟伺服器對一次
      onGone: (done) => {
        epoch.current++;
        setState((s) =>
          s
            ? done.reduce((acc, p) => {
                const v: ScoreValues = { ...(acc.courses[p.course].scores[p.group] ?? EMPTY_SCORE), [p.item]: p.value };
                return setItem(acc, p.course, p.group, { creative: v.creative, visual: v.visual, experience: v.experience, total: weightedTotal(v), at: p.at });
              }, s)
            : s,
        );
        void refresh();
      },
    });
  }, [token, key, refresh]);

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
    const onStorage = (e: StorageEvent) => {
      if (e.key === key) queue.changed(e.oldValue, e.newValue);
    };
    queue.kick();
    window.addEventListener('online', onBack);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      clearInterval(id);
      window.removeEventListener('online', onBack);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onBack);
      queue.stop();
    };
  }, [queue, refresh]);

  const firstPhase = useRef(phaseKey);
  useEffect(() => {
    if (firstPhase.current === phaseKey) return;
    firstPhase.current = phaseKey;
    void refresh();
  }, [phaseKey]);

  // 第一次還沒抓到：不用等 10 秒，快一點再試（有沒送出去的分數時也要抓）
  const loaded = state !== null;
  useEffect(() => {
    if (loaded) return;
    const id = setInterval(() => void refresh(), 2500);
    return () => clearInterval(id);
  }, [loaded, refresh]);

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
    save: (course, group, item, value) => queue.push({ course, group, item, value, at: Date.now() + cb.current.offset, round: state?.round }),
    pending: queue.size,
    status: queue.size === 0 ? 'saved' : queue.offline ? 'offline' : 'saving',
    flush: async () => {
      queue.kick();
      const end = Date.now() + FLUSH_MS;
      while (queue.size > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
      return queue.size === 0;
    },
  };
}

/** 伺服器不收的分數（例如斷網時改的，連上時已經封盤）：按掉之前都留著，重新整理也在 */
export function useLost(name: string): { lost: PendingScore[]; add: (p: PendingScore) => void; drop: (p?: { course: CourseId; group: string; item: ScoreItem }) => void } {
  const key = `lab.lost.${name}`;
  const [cells, setCells] = useState(() => parseScores(storageGet(key)));
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === key) setCells(parseScores(e.newValue));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);
  const edit = (change: (m: Map<string, PendingScore>) => void) =>
    setCells((cur) => {
      const saved = storageGet(key);
      const next = saved === null ? new Map(cur) : parseScores(saved);
      change(next);
      storageSet(key, stringifyScores(next));
      return next;
    });
  return {
    lost: [...cells.values()],
    add: (p) => edit((m) => void m.set(cellKey(p), p)),
    /** 不給就是全部 */
    drop: (p) => {
      if (cells.size && (!p || cells.has(cellKey(p)))) edit((m) => void (p ? m.delete(cellKey(p)) : m.clear()));
    },
  };
}
