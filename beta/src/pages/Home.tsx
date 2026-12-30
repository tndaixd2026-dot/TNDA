// 同一個網址的入口：登入 → 依身分分流。
//   學生：投資＋互評　業師：評分＋投資　來賓：投資　助教：登入頁的「助教入口」→ admin/
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { courseLabel, type PublicState } from '../../shared/types.ts';
import { storageGet, storageSet, useLive, useNow, type Live } from '../api.ts';
import { ConnectionDot, Logo, PhaseBadge } from '../ui/common.tsx';
import { Login } from './Login.tsx';
import { Mentor } from './Mentor.tsx';
import { Peer } from './Peer.tsx';
import { Market } from './Student.tsx';

// 登入後的憑證（不是密碼）
const TOKEN_KEY = 'lab.token';

export function Home() {
  const [token, setToken] = useState<string | null>(() => storageGet(TOKEN_KEY));
  const [notice, setNotice] = useState<string | null>(null);
  if (!token) {
    return (
      <Login
        notice={notice}
        onLogin={(t) => {
          storageSet(TOKEN_KEY, t);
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

  if (!live.pub || !live.me) return <div class="loading">連線中…</div>;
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
  return <StudentPages {...props} />;
}

type StudentTab = 'invest' | 'peer';

/** 開盤中先看投資；還沒開盤、互評開放中先看互評 */
function defaultTab(pub: PublicState, now: number): StudentTab {
  const phase = pub.courses[pub.active].phase;
  if (phase === 'open' || phase === 'dark') return 'invest';
  return now >= pub.event.peerOpenAt && now < pub.event.peerCloseAt ? 'peer' : 'invest';
}

function StudentPages(props: PageProps) {
  const { live, now, onLogout } = props;
  const pub = live.pub!;
  const [tab, setTab] = useState<StudentTab>(() => defaultTab(pub, now));
  const phase = pub.courses[pub.active].phase;
  const marketOn = phase === 'open' || phase === 'dark';
  return (
    <>
      <AppHeader live={live} now={now} onLogout={onLogout}>
        <TabButton on={tab === 'invest'} onClick={() => setTab('invest')} label="投資" dot={marketOn && tab !== 'invest'} />
        <TabButton on={tab === 'peer'} onClick={() => setTab('peer')} label="互評" />
      </AppHeader>
      {tab === 'invest' ? <Market {...props} /> : <Peer {...props} />}
    </>
  );
}

export function TabButton({ on, onClick, label, dot }: { on: boolean; onClick: () => void; label: ComponentChildren; dot?: boolean }) {
  return (
    <button type="button" class={`app-tab${on ? ' on' : ''}`} aria-current={on ? 'page' : undefined} onClick={onClick}>
      {label}
      {dot && <span class="app-tab-dot" aria-label="進行中" role="img" />}
    </button>
  );
}

/** 所有身分共用的頁首：標誌、身分、分頁、盤況、登出 */
export function AppHeader({ live, now, onLogout, children }: { live: Live; now: number; onLogout: (msg?: string) => void; children?: ComponentChildren }) {
  const pub = live.pub!;
  const me = live.me!;
  const pc = pub.courses[pub.active];
  return (
    <header class="app-head">
      <div class="app-head-row">
        <Logo tone="white" size={32} wordmark={false} />
        <div class="app-head-title">
          <strong>這個殼以！</strong>
          <span>{courseLabel(pub.active)}</span>
        </div>
        {children && (
          <nav class="app-tabs" aria-label="功能">
            {children}
          </nav>
        )}
        <span key={pc.phase} class="badge-swap app-head-phase">
          <PhaseBadge phase={pc.phase} remainingMs={pc.darkEndsAt ? pc.darkEndsAt - now : undefined} />
        </span>
      </div>
      <div class="app-head-who">
        <span class="app-head-name">{me.name}</span>
        {me.role !== 'student' && <span class="role-tag">{me.role === 'mentor' ? '業師' : '來賓'}</span>}
        <button type="button" class="link-btn" onClick={() => onLogout()}>
          登出
        </button>
        <ConnectionDot connected={live.connected} />
      </div>
    </header>
  );
}
