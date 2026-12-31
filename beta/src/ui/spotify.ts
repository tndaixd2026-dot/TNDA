// 連 Spotify：登入（PKCE，不需要密鑰）、換發憑證、呼叫播放 API、載入官方播放器。
// 憑證只留在負責播放的那台電腦（localStorage），不會送到我們的資料庫。
import { storageGet, storageSet } from '../api.ts';

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const SDK = 'https://sdk.scdn.co/spotify-player.js';
// 播放器規定要有 user-read-email、user-read-private；我們沒有讀這兩樣
const SCOPES = 'streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state';
export const TOKEN_KEY = 'lab.spotify';
const PENDING_KEY = 'lab.spotify.pending';

interface Tokens {
  clientId: string;
  access: string;
  refresh: string;
  expires: number;
}

export type SpotifyProblem = 'login' | 'premium' | 'denied' | 'browser' | 'device' | 'list' | 'busy' | 'network';
export class SpotifyError extends Error {
  problem: SpotifyProblem;
  /** Spotify 原本說什麼（只給查問題用） */
  detail: string;
  constructor(problem: SpotifyProblem, message: string, detail = '') {
    super(message);
    this.problem = problem;
    this.detail = detail;
  }
}

function saved(): Tokens | null {
  try {
    const t = JSON.parse(storageGet(TOKEN_KEY) ?? 'null') as Tokens | null;
    return t && typeof t.refresh === 'string' ? t : null;
  } catch {
    return null;
  }
}
/** 這個瀏覽器有沒有登入 Spotify（換了 Client ID 就要重新登入） */
export const isLinked = (clientId: string | null) => clientId !== null && saved()?.clientId === clientId;
export const unlink = () => storageSet(TOKEN_KEY, null);

/** 填在 Spotify 開發者網站的 Redirect URI：就是這個後台的網址 */
export const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');
/** Spotify 只接受 https 或 http://127.0.0.1（localhost 不行），瀏覽器在其他 http 網址也不給用加密功能 */
export const canAuthorize = () => window.isSecureContext && location.hostname !== 'localhost';

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n: number) => base64url(crypto.getRandomValues(new Uint8Array(n)));

/** 到 Spotify 登入，登入完會回到後台 */
export async function authorize(clientId: string) {
  const verifier = random(48);
  const state = random(16);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ clientId, verifier, state }));
  const q = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri(),
    scope: SCOPES,
    state,
    // 每次都讓人看到是哪個帳號、可以換：不然會一直用瀏覽器裡登入著的那一個
    show_dialog: 'true',
    code_challenge_method: 'S256',
    code_challenge: base64url(new Uint8Array(hash)),
  });
  location.assign(`${ACCOUNTS}/authorize?${q}`);
}

let callback: { code: string | null; error: string | null; clientId: string; verifier: string } | null = null;

/** 從 Spotify 回來時網址會帶 code：先收起來，把網址清乾淨。不是這個分頁剛剛發出去的就不理 */
export function takeCallback() {
  const q = new URLSearchParams(location.search);
  if (!q.has('state') || !(q.has('code') || q.has('error'))) return;
  history.replaceState(null, '', redirectUri());
  try {
    const p = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as { clientId: string; verifier: string; state: string } | null;
    sessionStorage.removeItem(PENDING_KEY);
    if (p && p.state === q.get('state')) callback = { code: q.get('code'), error: q.get('error'), clientId: p.clientId, verifier: p.verifier };
  } catch {
    // 不能用 sessionStorage：當作沒有登入
  }
}

async function tokenRequest(body: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; expires_in: number }> {
  let res: Response;
  try {
    res = await fetch(`${ACCOUNTS}/api/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body), signal: timeout(10_000) });
  } catch {
    throw new SpotifyError('network', '連不到 Spotify，請檢查網路');
  }
  if (res.status === 400 || res.status === 401) throw new SpotifyError('login', '請重新連接 Spotify');
  if (!res.ok) throw new SpotifyError('network', `Spotify 暫時不能用（${res.status}）`);
  return (await res.json()) as { access_token: string; refresh_token?: string; expires_in: number };
}

const keep = (clientId: string, t: { access_token: string; refresh_token?: string; expires_in: number }, old = '') =>
  storageSet(TOKEN_KEY, JSON.stringify({ clientId, access: t.access_token, refresh: t.refresh_token ?? old, expires: Date.now() + t.expires_in * 1000 } satisfies Tokens));

/** 登入完回到後台：換成憑證。回傳 false＝這次不是從 Spotify 回來的 */
export async function finishLogin(): Promise<boolean> {
  const c = callback;
  callback = null;
  if (!c) return false;
  if (!c.code) throw new SpotifyError('login', c.error === 'access_denied' ? '沒有同意連接 Spotify' : `Spotify 沒有讓你登入（${c.error}）`);
  keep(c.clientId, await tokenRequest({ client_id: c.clientId, grant_type: 'authorization_code', code: c.code, redirect_uri: redirectUri(), code_verifier: c.verifier }));
  return true;
}

let refreshing: Promise<string> | null = null;

/** 可以用的憑證；快過期就先換新的。登入失效會丟出 problem = 'login' */
export function accessToken(clientId: string, force = false): Promise<string> {
  const t = saved();
  if (!t || t.clientId !== clientId) return Promise.reject(new SpotifyError('login', '這台電腦還沒連接 Spotify'));
  if (!force && t.expires - Date.now() > 60_000) return Promise.resolve(t.access);
  refreshing ??= tokenRequest({ client_id: clientId, grant_type: 'refresh_token', refresh_token: t.refresh })
    .then(
      (n) => {
        // 換新的途中按了「中斷」：不要又存回去
        if (saved()?.refresh === t.refresh) keep(clientId, n, t.refresh);
        return n.access_token;
      },
      (err: SpotifyError) => {
        if (err.problem === 'login' && saved()?.refresh === t.refresh) unlink();
        throw err;
      },
    )
    .finally(() => (refreshing = null));
  return refreshing;
}

export async function spotifyApi(clientId: string, method: string, path: string, body?: unknown): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const token = await accessToken(clientId, attempt > 0);
    let res: Response;
    try {
      res = await fetch(API + path, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: timeout(8000),
      });
    } catch {
      throw new SpotifyError('network', '連不到 Spotify，請檢查網路');
    }
    if (res.ok) return method === 'GET' ? res.json().catch(() => null) : null;
    if (res.status === 401 && attempt === 0) continue;
    const said = await res
      .json()
      .then((j: { error?: { reason?: string; message?: string } }) => j.error)
      .catch(() => undefined);
    const detail = `${res.status} ${said?.reason ?? ''} ${said?.message ?? ''}`.trim();
    const fail = (problem: SpotifyProblem, message: string) => new SpotifyError(problem, message, detail);
    if (res.status === 401) throw fail('login', '請重新連接 Spotify');
    if (res.status === 403 && said?.reason === 'PREMIUM_REQUIRED') throw fail('premium', '這個 Spotify 帳號不是 Premium，不能播放');
    // 「現在不能做這個動作」（例如已經在播了）：不是帳號的問題
    if (res.status === 403 && /restriction|command failed/i.test(said?.message ?? '')) throw fail('busy', 'Spotify 現在不能播，請再按一次播放');
    if (res.status === 403) throw fail('denied', 'Spotify 不讓這個帳號播放，請確認建立應用程式的是同一個帳號');
    if (res.status === 404 && said?.message && !/device/i.test(`${said.message} ${said.reason ?? ''}`)) throw fail('list', 'Spotify 找不到這張播放清單，請確認它是公開的');
    if (res.status === 404) throw fail('device', 'Spotify 找不到這台電腦，請重新整理這個頁面，再按播放');
    if (res.status === 429) throw fail('busy', 'Spotify 說按太快了，等一下再按');
    throw fail('network', `Spotify 暫時不能用（${res.status}）`);
  }
}

function timeout(ms: number): AbortSignal {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

// ---------- 官方播放器（Web Playback SDK） ----------

export interface SdkState {
  paused: boolean;
  context?: { uri: string | null };
  track_window?: { current_track?: SdkTrack | null };
}
export interface SdkTrack {
  id?: string | null;
  uri?: string;
  name: string;
  artists: { name: string }[];
  album?: { name: string; images?: { url: string; width?: number | null; height?: number | null }[] };
  /** 這首在這個國家不能播，換成的另一個版本：原本的那首 */
  linked_from?: { id?: string | null } | null;
}
export interface SdkPlayer {
  connect(): Promise<boolean>;
  disconnect(): void;
  pause(): Promise<void>;
  resume(): Promise<void>;
  nextTrack(): Promise<void>;
  previousTrack(): Promise<void>;
  setVolume(v: number): Promise<void>;
  getCurrentState(): Promise<SdkState | null>;
  activateElement?(): Promise<void>;
  addListener(event: string, cb: (x: never) => void): unknown;
}
export interface SdkOptions {
  name: string;
  volume: number;
  getOAuthToken: (cb: (token: string) => void) => void;
}
interface SdkWindow {
  Spotify?: { Player: new (o: SdkOptions) => SdkPlayer };
  onSpotifyWebPlaybackSDKReady?: () => void;
}

let loading: Promise<void> | null = null;

export async function createSdk(options: SdkOptions): Promise<SdkPlayer> {
  const w = window as unknown as SdkWindow;
  loading ??= new Promise<void>((resolve, reject) => {
    const fail = () => {
      loading = null;
      reject(new SpotifyError('network', '載不到 Spotify 播放器，請檢查網路'));
    };
    const timer = setTimeout(fail, 20_000);
    w.onSpotifyWebPlaybackSDKReady = () => {
      clearTimeout(timer);
      resolve();
    };
    const s = document.createElement('script');
    s.src = SDK;
    s.onerror = () => {
      clearTimeout(timer);
      s.remove();
      fail();
    };
    document.head.append(s);
  });
  await loading;
  return new w.Spotify!.Player(options);
}
