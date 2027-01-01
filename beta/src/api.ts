// 前端與資料庫溝通：呼叫 Supabase（或本機版）的 RPC 函式，並用定時查詢保持同步。
// 不用 WebSocket：現場網路不穩時，每次查詢都是獨立的請求，斷線後下一次查詢就自動補上最新狀態。
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { CourseId, HistoryPoint, MeState, PublicState } from '../shared/types.ts';

/** 建置時決定：有設定就連 Supabase；空字串表示同一台主機（本機版） */
const BASE = (import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/+$/, '');
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY ?? '';

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** 上傳圖片、匯入名單這類大請求可以等久一點；其他請求逾時就放棄，避免卡住後面的下單與查詢 */
const SLOW_RPC = new Set([
  'lab_preview_page',
  'lab_admin_group',
  'lab_admin_slides',
  'lab_admin_roster',
  'lab_admin_account_save',
  'lab_group_cover',
  'lab_slide_image',
  'lab_admin_export',
  'lab_admin_peer_raw',
  'lab_admin_material_save',
  'lab_admin_grades_save',
  'lab_admin_test_scene',
]);
const TIMEOUT_MS = 10_000;
/** 定時查詢（0.7～2 秒一次）：卡住就早點放棄，下一次查詢會補上 */
const POLL_TIMEOUT_MS = 5_000;
const SLOW_TIMEOUT_MS = 60_000;

/** 後台功能說「密碼不對」時的通知，detail 是送出去的那個憑證或密碼 */
export const ADMIN_DENIED = 'lab-admin-denied';

export async function rpc<T>(fn: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
  // 手機網路卡住時，瀏覽器可能一分鐘以上才放棄；自己設逾時，讓畫面顯示「連線失敗」並繼續下一次查詢
  const ctrl = typeof AbortController === 'undefined' ? null : new AbortController();
  const ms = timeoutMs ?? (SLOW_RPC.has(fn) ? SLOW_TIMEOUT_MS : TIMEOUT_MS);
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
  let res: Response;
  let data: Record<string, unknown> | null;
  try {
    // 示範版（vite --mode demo）：資料庫就在瀏覽器裡，不連伺服器。其他版本打包時這段會整個拿掉
    if (import.meta.env.MODE === 'demo') res = await (await import('./demo/engine.ts')).demoFetch(fn, args);
    else res = await fetch(`${BASE}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // 新版 publishable key（sb_publishable_…）只放 apikey；舊版 anon key 是 JWT，另外放 Authorization
        ...(KEY ? { apikey: KEY } : {}),
        ...(KEY.startsWith('eyJ') ? { authorization: `Bearer ${KEY}` } : {}),
      },
      body: JSON.stringify(args),
      cache: 'no-store',
      signal: ctrl?.signal,
    });
    data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  } catch {
    throw new ApiError(0, 'network', '連線失敗，請再試一次');
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res.ok) {
    throw new ApiError(res.status, 'server', typeof data?.message === 'string' ? data.message : `伺服器錯誤（${res.status}）`);
  }
  if (data && typeof data === 'object' && typeof data.error === 'string' && typeof data.message === 'string') {
    // 後台的憑證過期：不管是哪一張卡片送的，都由 Admin.tsx 統一回到登入
    if (data.error === 'unauthorized' && typeof args.pw === 'string') window.dispatchEvent(new CustomEvent(ADMIN_DENIED, { detail: args.pw }));
    throw new ApiError(400, data.error, data.message);
  }
  return data as T;
}

export type HistoryMap = Record<CourseId, HistoryPoint[]>;

interface Unchanged {
  unchanged: true;
  version: number;
  now: number;
}

export interface Live {
  pub: PublicState | null;
  me: MeState | null;
  /** 登入失效（名單或密碼更新了）→ 回到登入頁 */
  meError: ApiError | null;
  history: HistoryMap | null;
  /** 伺服器時間 − 本機時間 */
  offset: number;
  connected: boolean;
  setMe: (me: MeState) => void;
  /** 馬上重新查詢一次（管理員按下操作後用）；查詢完成後 resolve */
  poke: () => Promise<void>;
}

/** 盤況有沒有「階段性」變化（換場、開盤、暗盤、封盤、取消封盤、重置） */
function phaseKey(s: PublicState): string {
  const c = (x: PublicState['courses']['wed']) => `${x.phase}:${x.openedAt ?? ''}:${x.darkEndsAt ?? ''}:${x.closedAt ?? ''}:${x.revealed}:${x.godRevealed}`;
  return `${s.active}|${c(s.courses.wed)}|${c(s.courses.thu)}`;
}

function mergePoints(old: HistoryPoint[], fresh: HistoryPoint[]): HistoryPoint[] {
  if (fresh.length === 0) return old;
  const next = old.slice();
  for (const p of fresh) {
    const i = next.findIndex((q) => q.id === p.id);
    if (i >= 0) next[i] = p;
    else next.push(p);
  }
  return next;
}

/**
 * 定時查詢公開狀態。
 * - token：學生端（登入後拿到的憑證），另外取得自己的投資，並每 15 秒回報一次「我在線上」（出席紀錄）
 * - history：大螢幕，另外取得走勢
 * - intervalMs：查詢間隔（大螢幕 0.7 秒、學生與管理員 2 秒）
 */
export function useLive(opts: { token?: string | null; history?: boolean; intervalMs?: number }): Live {
  const [pub, setPub] = useState<PublicState | null>(null);
  const [me, setMe] = useState<MeState | null>(null);
  const [meError, setMeError] = useState<ApiError | null>(null);
  const [history, setHistory] = useState<HistoryMap | null>(null);
  const [offset, setOffset] = useState(0);
  const [connected, setConnected] = useState(true);
  const failures = useRef(0);
  // 每次取得或寫入「我的投資」都編號；比最後一次採用的結果還早送出的回應直接丟掉，
  // 避免下單前送出的 lab_me 晚到，把剛下單的結果蓋回舊的
  const meSeq = useRef(0);
  const meApplied = useRef(0);
  const interval = opts.intervalMs ?? 2000;
  const pokeRef = useRef<() => Promise<void>>(() => Promise.resolve());

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let version: number | null = null;
    let lastKey = '';
    let hist: HistoryMap | null = null;
    let polling = false;
    let needFull = false;
    // 等「下一次查詢完成」的人（正在查詢時被叫，要等下一次：正在跑的那次可能是操作前送出的）
    let waiters: (() => void)[] = [];

    // 伺服器時間 − 本機時間：扣掉一半的來回時間，誤差最多是來回時間的一半。
    // 網路慢時（來回 > 1 秒）的樣本不準：只有第一次、或差距超過它的誤差（手機時鐘真的不準）才採用
    let synced = false;
    const noteTime = (serverNow: number, sentAt: number) => {
      const rtt = Date.now() - sentAt;
      const next = serverNow + rtt / 2 - Date.now();
      const slack = rtt > 1000 && synced ? rtt / 2 + 500 : 500;
      synced = true;
      setOffset((prev) => (Math.abs(prev - next) > slack ? next : prev));
    };

    async function refreshMe() {
      if (!opts.token) return;
      const id = ++meSeq.current;
      try {
        const fresh = await rpc<MeState>('lab_me', { token: opts.token });
        if (id < meApplied.current) return;
        meApplied.current = id;
        setMe(fresh);
        setMeError(null);
      } catch (err) {
        if (err instanceof ApiError && (err.code === 'bad_session' || err.code === 'not_in_roster')) setMeError(err);
      }
    }

    async function loadHistory(full: boolean) {
      const lastId = (c: CourseId) => (full || !hist ? 0 : (hist[c][hist[c].length - 1]?.id ?? 0));
      const fresh = await rpc<HistoryMap>('lab_history', { after_wed: lastId('wed'), after_thu: lastId('thu') }, POLL_TIMEOUT_MS);
      hist = full || !hist ? fresh : { wed: mergePoints(hist.wed, fresh.wed), thu: mergePoints(hist.thu, fresh.thu) };
      setHistory(hist);
    }

    async function poll() {
      if (polling || stopped) return;
      polling = true;
      if (timer) clearTimeout(timer);
      const mine = waiters;
      waiters = [];
      try {
        const sentAt = Date.now();
        const s = await rpc<PublicState | Unchanged>('lab_state', { since: version }, POLL_TIMEOUT_MS);
        failures.current = 0;
        setConnected(true);
        noteTime(s.now, sentAt);
        if (!('unchanged' in s)) {
          const key = phaseKey(s);
          const changed = key !== lastKey;
          setPub(s);
          if (changed) void refreshMe();
          // 走勢抓成功才記下版本：失敗的話下一次查詢不會是「沒變」，會再抓一次（換場、揭曉時要整份重抓）
          if (opts.history) await loadHistory(changed || needFull || !hist).then(
            () => (needFull = false),
            (err) => {
              if (changed) needFull = true;
              throw err;
            },
          );
          lastKey = key;
          version = s.version;
        }
      } catch {
        failures.current++;
        if (failures.current >= 2) setConnected(false);
      } finally {
        polling = false;
        for (const w of mine) w();
        if (!stopped) timer = setTimeout(poll, waiters.length ? 0 : document.visibilityState === 'hidden' ? 5000 : interval);
      }
    }
    pokeRef.current = () =>
      new Promise<void>((resolve) => {
        if (stopped) return resolve();
        waiters.push(resolve);
        void poll();
      });

    void poll();
    void refreshMe();
    const heartbeat = opts.token ? setInterval(() => void refreshMe(), 15_000) : null;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void poll();
        void refreshMe();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);

    return () => {
      stopped = true;
      for (const w of waiters) w();
      waiters = [];
      if (timer) clearTimeout(timer);
      if (heartbeat) clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [opts.token, opts.history, interval]);

  // 外部寫入（下單的回應）一律最新：之前送出、還沒回來的 lab_me 都作廢
  const applyMe = useCallback((next: MeState) => {
    meApplied.current = ++meSeq.current;
    setMe(next);
  }, []);
  const poke = useCallback(() => pokeRef.current(), []);
  return { pub, me, meError, history, offset, connected, setMe: applyMe, poke };
}

/** 以伺服器時間為準、每 intervalMs 更新一次的「現在」。 */
export function useNow(offset: number, intervalMs = 250): number {
  const [now, setNow] = useState(() => Date.now() + offset);
  useEffect(() => {
    setNow(Date.now() + offset);
    const id = setInterval(() => setNow(Date.now() + offset), intervalMs);
    return () => clearInterval(id);
  }, [offset, intervalMs]);
  return now;
}

export function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function storageSet(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // 私密瀏覽等情況無法存，忽略
  }
}

/**
 * 進後台用的憑證（後台帳號登入後拿到的），或備用密碼；兩種都當成 pw 傳給 lab_admin_*。
 * 只存在這個分頁（sessionStorage）：關掉分頁就要重新登入，現場電腦不會一直開著後台
 */
const ADMIN_KEY = 'lab.admin';
export function adminGet(): string | null {
  try {
    return sessionStorage.getItem(ADMIN_KEY);
  } catch {
    return null;
  }
}
export function adminSet(value: string | null) {
  try {
    if (value === null) sessionStorage.removeItem(ADMIN_KEY);
    else sessionStorage.setItem(ADMIN_KEY, value);
  } catch {
    // 私密瀏覽等情況無法存，忽略（重新整理後要再登入）
  }
}
