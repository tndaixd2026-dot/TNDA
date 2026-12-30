// 最上面那一條：一眼看出是測試版，按一下就換成另一個身分（不用打字登入）。
import { useEffect, useRef, useState } from 'preact/hooks';
import type { LoginResult } from '../../shared/types.ts';
import { ApiError, rpc } from '../api.ts';
import { ADMIN_PASSWORD } from './constants.ts';
import type { SyncStatus } from './engine.ts';
import { onStorage, type Page } from './shims.ts';

interface Person {
  id: string;
  label: string;
  name: string;
  password: string;
}
const PEOPLE: Person[] = [
  { id: 's1', label: '學生王小明', name: '王小明', password: '0101' },
  { id: 's2', label: '學生徐子軒', name: '徐子軒', password: '0101' },
  { id: 'm1', label: '業師A', name: '業師A', password: 'A1234' },
  { id: 'm2', label: '業師D', name: '業師D', password: 'D1234' },
  { id: 'g1', label: '來賓', name: '來賓', password: 'TNDA' },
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
  off: '資料只在這台裝置',
};

export function Bar({ page, go, notify, sync }: { page: Page; go: (page: Page) => void; notify: (text: string) => void; sync: SyncStatus }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [, redraw] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => onStorage((key) => (key === null || key === TOKEN_KEY || key === ADMIN_KEY) && redraw((n) => n + 1)), []);
  const current = currentId(page);

  // 手機上按鈕排不下：目前的身分捲到看得到的地方
  useEffect(() => {
    const el = bar.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    const box = bar.current;
    if (!el || !box) return;
    const left = el.offsetLeft - box.offsetLeft;
    if (left < box.scrollLeft || left + el.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = Math.max(0, left - 16);
  }, [current]);

  async function pick(p: Person) {
    if (busy) return;
    setBusy(p.id);
    try {
      localStorage.setItem(TOKEN_KEY, await tokenFor(p));
      go('home');
    } catch (err) {
      const code = err instanceof ApiError ? err.code : '';
      if (code === 'bad_password' || code === 'locked') {
        localStorage.removeItem(TOKEN_KEY);
        go('home');
        notify(`${p.label}的密碼改過了，請自己登入`);
      } else notify((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const button = (id: string, label: string, onClick: () => void) => (
    <button key={id} type="button" class="demo-who" aria-pressed={current === id} disabled={busy !== null && busy !== id} onClick={onClick}>
      {label}
    </button>
  );
  return (
    <div class="demo-bar" ref={bar} role="toolbar" aria-label="測試版：切換身分" data-demo-ui>
      <span class="demo-note">
        <strong>測試版</strong> 資料都是假的
      </span>
      {PEOPLE.map((p) => button(p.id, p.label, () => void pick(p)))}
      {button('admin', '助教後台', () => {
        sessionStorage.setItem(ADMIN_KEY, ADMIN_PASSWORD);
        go('admin');
      })}
      {button('screen', '大螢幕', () => go('screen'))}
      {SYNC_TEXT[sync] && (
        <span class="demo-sync" role="status">
          {SYNC_TEXT[sync]}
        </span>
      )}
    </div>
  );
}
