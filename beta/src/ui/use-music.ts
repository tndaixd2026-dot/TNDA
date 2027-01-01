// 後台的背景音樂：每個開著後台的分頁都能控制，只有一個分頁負責出聲（它才會連 Spotify）。
import { useEffect, useRef, useState } from 'preact/hooks';
import { type MusicState, type MusicStatus } from '../../shared/music.ts';
import { rpc, type Live } from '../api.ts';
import { MusicPlayer } from './music-player.ts';
import { momentHere } from './screens.ts';
import { accessToken, authorize, canAuthorize, createSdk, finishLogin, isLinked, spotifyApi, takeCallback, TOKEN_KEY, unlink } from './spotify.ts';

/** 預覽版的沙盒連不到 Spotify */
export const canPlayMusic = import.meta.env.MODE !== 'demo';

export interface Music {
  state: MusicState | null;
  /** 由這個分頁播 */
  mine: boolean;
  /** 剛按下、還沒回來 */
  busy: boolean;
  /** 流程現在在哪一段 */
  moment: string;
  /** 送出設定或指令；成功回傳 true */
  send: (patch: Record<string, unknown>) => Promise<boolean>;
  /** 改由這個分頁播；還沒登入 Spotify 就先去登入。relink＝重新登入 */
  claim: (relink?: boolean) => Promise<void>;
  /** 這個分頁不播了，也忘記 Spotify 的登入 */
  forget: () => Promise<void>;
}

const TAB_KEY = 'lab.music.tab';
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

/** 這個分頁的代號：重新整理後不變，另開的分頁不一樣（「複製分頁」會連代號一起複製，用鎖分開） */
async function tabId(signal: AbortSignal): Promise<string> {
  let id = newId();
  try {
    id = sessionStorage.getItem(TAB_KEY) ?? id;
    if (navigator.locks) {
      const hold = (name: string) =>
        new Promise<boolean>((got) => {
          navigator.locks
            .request(`lab-music-${name}`, { ifAvailable: true }, (lock) => {
              got(lock !== null);
              if (lock) return new Promise<void>((done) => signal.addEventListener('abort', () => done()));
            })
            // 不給用鎖（沙盒）：當作沒有這個功能
            .catch(() => got(true));
        });
      // 重新整理時，上一頁的鎖可能慢一點才放開
      let mine = await hold(id);
      for (let i = 0; i < 3 && !mine && !signal.aborted; i++) {
        await new Promise((r) => setTimeout(r, 200));
        mine = await hold(id);
      }
      if (!mine) await hold((id = newId()));
    }
    sessionStorage.setItem(TAB_KEY, id);
  } catch {
    // 不能存：這次用新的代號
  }
  return id;
}

/** 每秒一次。放在 Worker 裡，分頁切到背景時才不會被瀏覽器放慢 */
function everySecond(fn: () => void): () => void {
  try {
    const url = URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),1000)'], { type: 'text/javascript' }));
    const w = new Worker(url);
    URL.revokeObjectURL(url);
    w.onmessage = fn;
    return () => w.terminate();
  } catch {
    const id = setInterval(fn, 1000);
    return () => clearInterval(id);
  }
}

if (canPlayMusic) takeCallback();

export function useMusic({ pw, live, watch, notify }: { pw: string; live: Live; watch: boolean; notify: (text: string, tone?: 'info' | 'error') => void }): Music {
  const [me, setMe] = useState<string | null>(null);
  const [state, setState] = useState<MusicState | null>(null);
  const [busy, setBusy] = useState(false);
  const player = useRef<MusicPlayer | null>(null);
  /** 這個瀏覽器登入或登出了 Spotify：播放器重來 */
  const [round, setRound] = useState(0);
  const latest = useRef(live);
  latest.current = live;
  const mine = me !== null && state?.device === me;
  const clientId = state?.clientId ?? null;
  const moment = () => {
    const l = latest.current;
    return l.pub ? momentHere(l.pub, Date.now() + l.offset) : '';
  };

  // 按了按鈕之後，才回來的舊狀態不能蓋掉新的
  const writes = useRef(0);
  async function read(fn: string, args: Record<string, unknown>, timeoutMs?: number): Promise<MusicState> {
    const at = writes.current;
    const m = await rpc<MusicState>(fn, { pw, ...args }, timeoutMs);
    if (at === writes.current) setState(m);
    return m;
  }
  async function write(patch: Record<string, unknown>): Promise<MusicState> {
    const m = await rpc<MusicState>('lab_admin_music', { pw, patch });
    writes.current++;
    setState(m);
    return m;
  }
  async function send(patch: Record<string, unknown>): Promise<boolean> {
    setBusy(true);
    try {
      await write(patch);
      return true;
    } catch (err) {
      notify((err as Error).message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const ctrl = new AbortController();
    void (async () => {
      const id = await tabId(ctrl.signal);
      if (ctrl.signal.aborted) return;
      // 剛從 Spotify 登入回來：先換好憑證，這個分頁的播放器才開始連（setMe 之後）
      const linked = canPlayMusic
        ? await finishLogin().catch((err: Error) => {
            if (!ctrl.signal.aborted) notify(err.message, 'error');
            return false;
          })
        : false;
      if (ctrl.signal.aborted) return;
      setMe(id);
      if (linked && (await send({ device: id }))) notify('已經連上 Spotify，由這台電腦播放');
    })();
    return () => ctrl.abort();
  }, []);

  // 不是由這個分頁播：看得到卡片時才查狀態
  useEffect(() => {
    if (mine) return;
    const load = () => {
      if (document.visibilityState !== 'hidden') read('lab_admin_music', {}).catch(() => undefined);
    };
    load();
    // 沒開著卡片也要知道是不是輪到自己（重新整理後接回來）
    const id = setInterval(load, watch ? 2000 : 15_000);
    return () => clearInterval(id);
  }, [mine, watch, pw]);

  // 由這個分頁播
  useEffect(() => {
    if (!mine || !clientId || !me || !canPlayMusic) return;
    const p = new MusicPlayer({
      who: me,
      report: (status: MusicStatus) => read('lab_admin_music_report', { who: me, status }, 5000),
      patch: write,
      moment,
      connected: () => latest.current.connected,
      poke: () => void latest.current.poke(),
      createSdk,
      token: () => accessToken(clientId),
      api: (method, path, body) => spotifyApi(clientId, method, path, body),
      onTaken: (m) => {
        setState(m);
        notify('改由另一台電腦播放');
      },
    });
    player.current = p;
    void p.start();
    const stop = everySecond(() => {
      // 公開狀態平常兩秒查一次、在背景時五秒：開盤、頒獎要馬上知道，跟著每秒查
      void latest.current.poke();
      void p.tick();
    });
    const touch = () => p.activate();
    document.addEventListener('click', touch);
    // 同一個瀏覽器的另一個分頁登出（或重新登入）了 Spotify
    const linked = isLinked(clientId);
    const onStorage = (e: StorageEvent) => {
      if ((e.key === TOKEN_KEY || e.key === null) && isLinked(clientId) !== linked) setRound((n) => n + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => {
      stop();
      document.removeEventListener('click', touch);
      window.removeEventListener('storage', onStorage);
      p.stop();
      player.current = null;
    };
  }, [mine, clientId, me, pw, round]);

  async function claim(relink = false) {
    if (!me || !clientId) return;
    if (relink || !isLinked(clientId)) {
      if (!canAuthorize()) return notify('Spotify 只接受 https 或 127.0.0.1 開頭的網址，請換網址打開後台', 'error');
      setBusy(true);
      try {
        await authorize(clientId);
      } catch {
        setBusy(false);
        notify('這個瀏覽器不能登入 Spotify，請改用電腦上的 Chrome 或 Edge', 'error');
      }
      return;
    }
    await send({ device: me });
  }
  async function forget() {
    // 先忘記、先停，連不上伺服器也一樣有效（播放器重來後會說要重新連接）
    unlink();
    player.current?.stop();
    setRound((n) => n + 1);
    if (mine) await write({ device: '' }).catch(() => undefined);
  }

  return { state, mine, busy, moment: moment(), send, claim, forget };
}
