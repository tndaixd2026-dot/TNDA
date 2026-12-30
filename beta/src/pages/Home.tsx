// 同一個網址的入口：登入 → 依身分分流。
//   學生：投資＋互評　業師：評分＋投資　來賓：投資　助教：登入頁的「助教入口」→ admin/
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { courseLabel, type MeState, type PublicState } from '../../shared/types.ts';
import { storageGet, storageSet, useLive, useNow, type Live } from '../api.ts';
import { Logo, PhaseBadge } from '../ui/common.tsx';
import { usePeer } from '../ui/peer/store.ts';
import { Login } from './Login.tsx';
import { Mentor } from './Mentor.tsx';
import { Peer } from './Peer.tsx';
import { Market } from './Student.tsx';

// 登入後的憑證（不是密碼）
const TOKEN_KEY = 'lab.token';
// 學生選的分頁：重新整理後留在同一頁；換人登入就忘掉
const TAB_KEY = 'lab.tab';

export function Home() {
  const [token, setToken] = useState<string | null>(() => storageGet(TOKEN_KEY));
  const [notice, setNotice] = useState<string | null>(null);
  if (!token) {
    return (
      <Login
        notice={notice}
        onLogin={(t) => {
          storageSet(TOKEN_KEY, t);
          tabSet(null);
          setNotice(null);
          setToken(t);
        }}
      />
    );
  }
  return (
    <Shell
      key={token}
      token={token}
      onLogout={(msg) => {
        storageSet(TOKEN_KEY, null);
        tabSet(null);
        setNotice(msg ?? null);
        setToken(null);
      }}
    />
  );
}

export interface PageProps {
  token: string;
  live: Live;
  now: number;
  onLogout: (msg?: string) => void;
}

function Shell({ token, onLogout }: { token: string; onLogout: (msg?: string) => void }) {
  const live = useLive({ token });
  const now = useNow(live.offset, 250);
  // 登入失效（密碼被重設、名單更新）→ 回到登入頁
  useEffect(() => {
    if (live.meError) onLogout(live.meError.message);
  }, [live.meError]);

  if (!live.pub || !live.me) {
    return (
      <div class="loading app-loading" role="status">
        <Logo tone="orange" size={48} wordmark={false} />
        {live.connected ? '連線中…' : '連不上，正在再試一次'}
        {!live.connected && (
          <button type="button" class="btn btn-outline" onClick={() => onLogout()}>
            回登入頁
          </button>
        )}
      </div>
    );
  }
  const props: PageProps = { token, live, now, onLogout };
  if (live.me.role === 'mentor') return <Mentor {...props} />;
  if (live.me.role === 'guest') {
    return (
      <>
        <AppHeader live={live} now={now} onLogout={onLogout} />
        <Market {...props} />
      </>
    );
  }
  return <StudentPages {...props} pub={live.pub} me={live.me} />;
}

type StudentTab = 'invest' | 'peer';

function tabGet(): StudentTab | null {
  try {
    const v = sessionStorage.getItem(TAB_KEY);
    return v === 'invest' || v === 'peer' ? v : null;
  } catch {
    return null;
  }
}
function tabSet(tab: StudentTab | null) {
  try {
    if (tab) sessionStorage.setItem(TAB_KEY, tab);
    else sessionStorage.removeItem(TAB_KEY);
  } catch {
    // 私密瀏覽等情況無法存，忽略
  }
}

/** 現在這一場開盤中，而且自己在這一場的名單上 */
function marketOn(pub: PublicState, me: MeState): boolean {
  const phase = pub.courses[pub.active].phase;
  return (phase === 'open' || phase === 'dark') && !!me.courses[pub.active];
}

/** 開盤中先看投資；還沒開盤、互評開放中先看互評 */
function defaultTab(pub: PublicState, me: MeState, now: number): StudentTab {
  if (marketOn(pub, me)) return 'invest';
  return now >= pub.event.peerOpenAt && now < pub.event.peerCloseAt ? 'peer' : 'invest';
}

function StudentPages(props: PageProps & { pub: PublicState; me: MeState }) {
  const { token, live, now, onLogout, pub, me } = props;
  const [tab, setTabState] = useState<StudentTab>(() => tabGet() ?? defaultTab(pub, me, now));
  // 互評的內容和自動存檔放在這裡：切到投資再回來不會掉資料，也會繼續存
  const peer = usePeer(token, live, pub, now, onLogout);
  const on = marketOn(pub, me);
  const dark = pub.courses[pub.active].phase === 'dark';

  function setTab(t: StudentTab) {
    if (t === tab) return;
    tabSet(t);
    setTabState(t);
    window.scrollTo(0, 0);
  }

  // 在互評頁時開盤：分頁變成橘色，不強迫切過去
  const hot = on && tab !== 'invest';
  const todo = peer.todo > 1 ? `${peer.todo} 堂沒送` : peer.todo === 1 ? '還沒送' : peer.unsent ? '改了沒送' : undefined;
  return (
    <>
      <AppHeader live={live} now={now} onLogout={onLogout} quiet={tab === 'peer'}>
        <TabButton on={tab === 'invest'} onClick={() => setTab('invest')} label="投資" hot={hot} hint={hot ? (dark ? '快封盤了' : '開盤中') : undefined} />
        <TabButton on={tab === 'peer'} onClick={() => setTab('peer')} label="互評" hint={todo} />
      </AppHeader>
      <span class="app-sr" role="status">
        {hot ? '投資開盤中，可以切到投資' : ''}
      </span>
      {tab === 'invest' ? <Market {...props} /> : <Peer {...props} peer={peer} onInvest={on ? () => setTab('invest') : undefined} />}
    </>
  );
}

/** 頁首的分頁。dot：小圓點；hint：分頁名稱旁的小字；hot：整個分頁變橘色，提醒可以切過去 */
export function TabButton({
  on,
  onClick,
  label,
  dot,
  hint,
  hot,
}: {
  on: boolean;
  onClick: () => void;
  label: ComponentChildren;
  dot?: boolean;
  hint?: string;
  hot?: boolean;
}) {
  return (
    <button type="button" class={`app-tab${on ? ' on' : ''}${hot ? ' hot' : ''}`} aria-current={on ? 'page' : undefined} onClick={onClick}>
      {label}
      {hint && <span class="app-tab-hint">{hint}</span>}
      {dot && <span class="app-tab-dot" aria-label="進行中" role="img" />}
    </button>
  );
}

/**
 * 所有身分共用的頁首：標誌、姓名、分頁、盤況、登出。
 * 手機上分兩列，往下捲時只留分頁那一列；quiet：不顯示盤況（和投資無關的頁面）
 */
export function AppHeader({
  live,
  now,
  onLogout,
  children,
  quiet,
}: {
  live: Live;
  now: number;
  onLogout: (msg?: string) => void;
  children?: ComponentChildren;
  quiet?: boolean;
}) {
  const pub = live.pub!;
  const me = live.me!;
  const pc = pub.courses[pub.active];
  return (
    <header class={`app-head${children ? ' app-head-tabs' : ''}`}>
      <div class="app-head-row">
        <Logo tone="white" size={30} wordmark={false} />
        <div class="app-head-title">
          <strong>
            <span class="app-head-name">{me.name}</span>
            {me.role !== 'student' && <span class="role-tag">{me.role === 'mentor' ? '業師' : '來賓'}</span>}
          </strong>
          <span>{quiet ? '這個殼以！' : courseLabel(pub.active)}</span>
        </div>
        {!quiet && (
          <span key={pc.phase} class="badge-swap app-head-phase">
            <PhaseBadge phase={pc.phase} remainingMs={pc.darkEndsAt ? pc.darkEndsAt - now : undefined} />
          </span>
        )}
        <button type="button" class="app-head-out" onClick={() => onLogout()}>
          登出
        </button>
        {children && (
          <nav class="app-tabs" aria-label="功能">
            {children}
          </nav>
        )}
      </div>
      <div role="status">{!live.connected && <p class="app-head-off">連線中斷，正在重新連線</p>}</div>
    </header>
  );
}
