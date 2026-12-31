// 最上面那一條：一眼看出是測試版，按一下就換成另一個身分（不用打字登入）。
// 電腦：所有身分排成一列；手機排不下，收在「換身分」裡。
import { useEffect, useRef, useState } from 'preact/hooks';
import type { LoginResult } from '../../shared/types.ts';
import { ApiError, rpc } from '../api.ts';
import { useConfirm } from '../ui/confirm.tsx';
import { ADMIN_PASSWORD, SCENE_NAME } from './constants.ts';
import { currentScene, restartScene, sceneIsOver, type SyncStatus } from './engine.ts';
import { onStorage, type Page } from './shims.ts';

interface Person {
  id: string;
  label: string;
  /** 清單裡的一句說明 */
  note: string;
  name: string;
  password: string;
}
const PEOPLE: Person[] = [
  { id: 's1', label: '學生王小明', note: '兩堂都修', name: '王小明', password: '0101' },
  { id: 's2', label: '學生徐子軒', note: '只修跨域', name: '徐子軒', password: '0101' },
  { id: 'm1', label: '業師A', note: 'VSAI', name: '業師A', password: '1001' },
  { id: 'm2', label: '業師D', note: '跨域', name: '業師D', password: '1004' },
  { id: 'g1', label: '來賓', note: '暱稱巴菲特，只有投資', name: '巴菲特', password: '4001' },
];

const TOKEN_KEY = 'lab.token';
const ADMIN_KEY = 'lab.admin';
const TOKENS_KEY = 'demo.tokens';

/** 每個身分上次登入的憑證：換回來時不用重新登入 */
function savedTokens(): Record<string, string> {
  try {
    return (JSON.parse(localStorage.getItem(TOKENS_KEY) ?? '{}') as Record<string, string>) ?? {};
  } catch {
    return {};
  }
}
function read(kind: 'localStorage' | 'sessionStorage', key: string): string | null {
  try {
    return window[kind].getItem(key);
  } catch {
    return null;
  }
}

/** 目前是哪個身分；自己在登入頁打字登入的人不在清單裡，就都不標 */
function currentId(page: Page): string | null {
  if (page === 'screen') return 'screen';
  if (page === 'admin') return read('sessionStorage', ADMIN_KEY) ? 'admin' : null;
  const token = read('localStorage', TOKEN_KEY);
  const tokens = savedTokens();
  return PEOPLE.find((p) => token && tokens[p.id] === token)?.id ?? null;
}

async function tokenFor(p: Person): Promise<string> {
  const old = savedTokens()[p.id];
  if (old) {
    try {
      await rpc('lab_me', { token: old });
      return old;
    } catch (err) {
      if (!(err instanceof ApiError) || err.code === 'network') throw err;
      // 登入失效（密碼被重設、換了情境）：重新登入
    }
  }
  const res = await rpc<LoginResult>('lab_login', { name: p.name, password: p.password });
  localStorage.setItem(TOKENS_KEY, JSON.stringify({ ...savedTokens(), [p.id]: res.token }));
  return res.token;
}

const SYNC_TEXT: Record<SyncStatus, string> = {
  wait: '',
  on: '和其他裝置同步中',
  readonly: '你改的只在這台裝置',
  off: '這個分頁自己一份，不會同步',
};
const WIDE = '(min-width: 900px)';
const OVER_CHECK_MS = 20_000;

function useWide(): boolean {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    // 舊版 Safari 沒有 MediaQueryList 的 change 事件：看視窗大小
    const onSize = () => setWide(matchMedia(WIDE).matches);
    window.addEventListener('resize', onSize);
    return () => window.removeEventListener('resize', onSize);
  }, []);
  return wide;
}

/** 台上那組的時間早就到了：提醒可以重新開始 */
function useSceneOver(): [boolean, () => void] {
  const [over, setOver] = useState(false);
  const check = useRef(() => {
    sceneIsOver().then(setOver, () => undefined);
  }).current;
  useEffect(() => {
    check();
    const id = setInterval(() => document.visibilityState === 'visible' && check(), OVER_CHECK_MS);
    return () => clearInterval(id);
  }, []);
  return [over, check];
}

export function Bar({
  page,
  go,
  notify,
  sync,
}: {
  page: Page;
  go: (page: Page) => void;
  notify: (text: string, tone?: 'info' | 'error') => void;
  sync: SyncStatus;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [, redraw] = useState(0);
  const wide = useWide();
  const [over, checkOver] = useSceneOver();
  const confirm = useConfirm();
  const box = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => onStorage((key) => (key === null || key === TOKEN_KEY || key === ADMIN_KEY) && redraw((n) => n + 1)), []);
  const current = currentId(page);

  // 清單打開時：按 Esc 或按外面就收起來
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      toggle.current?.focus();
    };
    const onDown = (e: Event) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  async function pick(p: Person) {
    if (busy) return;
    setBusy(p.id);
    try {
      localStorage.setItem(TOKEN_KEY, await tokenFor(p));
      setOpen(false);
      go('home');
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      if (code === 'bad_password' || code === 'locked') {
        localStorage.removeItem(TOKEN_KEY);
        setOpen(false);
        go('home');
        notify(`${p.label}的密碼改過了，請自己登入`, 'error');
      } else notify((err as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }
  const entries = [
    ...PEOPLE.map((p) => ({ id: p.id, label: p.label, note: p.note, run: () => void pick(p) })),
    {
      id: 'admin',
      label: '助教後台',
      note: '盤況、評分、互評',
      run: () => {
        sessionStorage.setItem(ADMIN_KEY, ADMIN_PASSWORD);
        setOpen(false);
        go('admin');
      },
    },
    {
      id: 'screen',
      label: '場控台',
      note: 'LED 牆和電視要放什麼',
      run: () => {
        setOpen(false);
        go('screen');
      },
    },
  ];

  async function restart() {
    const name = SCENE_NAME[currentScene()] ?? '提報現場';
    setOpen(false);
    const ok = await confirm.ask({ title: `重新開始「${name}」？`, body: '時間重新算，剛才評的分數和投資都會清掉，其他同步中的裝置也一起重來', ok: '重新開始' });
    if (!ok) return;
    setBusy('restart');
    try {
      await restartScene();
      checkOver();
      notify(`「${name}」重新開始了`);
    } catch (err) {
      notify((err as Error).message, 'error');
    } finally {
      setBusy(null);
    }
  }

  const button = (e: (typeof entries)[number], note: boolean) => (
    <button key={e.id} type="button" class="demo-who" aria-pressed={current === e.id} disabled={busy !== null && busy !== e.id} onClick={e.run}>
      {e.label}
      {note && <small>{e.note}</small>}
    </button>
  );
  const restartButton = (
    <button type="button" class={`demo-restart${over ? ' on' : ''}`} disabled={busy !== null} onClick={() => void restart()}>
      {over ? '時間到了，重新開始' : '重新開始'}
    </button>
  );
  const status = (
    <span class="demo-sync" role="status">
      {SYNC_TEXT[sync]}
    </span>
  );

  return (
    <>
      <nav class="demo-top" ref={box} aria-label="測試版，切換身分" data-demo-ui>
        {wide ? (
          <div class="demo-bar">
            <span class="demo-note">
              <strong>測試版</strong> 資料都是假的
            </span>
            {entries.map((e) => button(e, false))}
            {status}
            {restartButton}
          </div>
        ) : (
          <>
            <div class="demo-bar">
              <span class="demo-note">
                <strong>測試版</strong> {entries.find((e) => e.id === current)?.label ?? '還沒選身分'}
              </span>
              {over && !open && restartButton}
              <button ref={toggle} type="button" class="demo-switch" aria-expanded={open} aria-controls="demo-list" onClick={() => setOpen(!open)}>
                {open ? '收起' : '換身分'}
                <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                  <path d={open ? 'M2 8l4-4 4 4' : 'M2 4l4 4 4-4'} fill="none" stroke="currentColor" stroke-width="2" />
                </svg>
              </button>
            </div>
            {open && (
              <div class="demo-list" id="demo-list">
                {entries.map((e) => button(e, true))}
                {restartButton}
                {status}
              </div>
            )}
          </>
        )}
      </nav>
      {confirm.node}
    </>
  );
}
