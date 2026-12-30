// 助教後台：事前準備 → 當天現場 → 業師評分 → 學生互評 → 結算輸出。
import { useEffect, useRef, useState } from 'preact/hooks';
import { COURSE_IDS, type AdminOverview } from '../../shared/types.ts';
import { AccountsCard, GroupsCard, SlidesCard } from './AdminEvent.tsx';
import { LiveTab, useWakeLock, type AdminCtx } from './AdminLive.tsx';
import { BoardCard, Checklist, OrderCard, ResetCard, RosterCard } from './AdminPrep.tsx';
import { EventCard, ExportCard, MaterialsCard, TestBar } from './AdminExtra.tsx';
import { PeersTab } from './AdminPeers.tsx';
import { ResultsTab } from './AdminResults.tsx';
import { JudgesCard, ScoresTab } from './AdminScores.tsx';
import { ApiError, rpc, storageGet, storageSet, useLive, useNow } from '../api.ts';
import { ConnectionDot, Eyebrow, Logo, useToast } from '../ui/common.tsx';
import { useConfirm } from '../ui/confirm.tsx';

const PW_KEY = 'lab.admin';

/** 管理員密碼只存在這個分頁（sessionStorage）：關掉分頁就要重新登入，現場電腦不會一直留著密碼 */
function pwGet(): string | null {
  try {
    return sessionStorage.getItem(PW_KEY);
  } catch {
    return null;
  }
}
function pwSet(value: string | null) {
  try {
    if (value === null) sessionStorage.removeItem(PW_KEY);
    else sessionStorage.setItem(PW_KEY, value);
  } catch {
    // 私密瀏覽等情況無法存，忽略（重新整理後要再登入）
  }
}

export function Admin() {
  const [pw, setPw] = useState<string | null>(() => {
    // 舊版存在 localStorage（明碼、不會過期）：搬到這個分頁後刪掉
    const old = storageGet(PW_KEY);
    if (old !== null) {
      storageSet(PW_KEY, null);
      pwSet(old);
    }
    return pwGet();
  });
  if (!pw) {
    return (
      <AdminLogin
        onOk={(p) => {
          pwSet(p);
          setPw(p);
        }}
      />
    );
  }
  return (
    <AdminPanel
      pw={pw}
      onLogout={() => {
        pwSet(null);
        setPw(null);
      }}
    />
  );
}

function AdminLogin({ onOk }: { onOk: (pw: string) => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function submit(e: Event) {
    e.preventDefault();
    try {
      await rpc('lab_admin_check', { pw: value });
      onOk(value);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <div class="admin admin-login">
      <header class="admin-header">
        <Logo tone="white" size={36} />
      </header>
      <form class="card login-card" onSubmit={submit}>
        <Eyebrow>Admin · 管理員</Eyebrow>
        <h1 class="card-title">管理員登入</h1>
        <input
          class="text-input"
          type="password"
          value={value}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          placeholder="管理員密碼"
          autocomplete="current-password"
          autoFocus
        />
        {error && <p class="form-error">{error}</p>}
        <button class="btn btn-primary btn-block" type="submit" disabled={!value}>
          登入
        </button>
      </form>
    </div>
  );
}

type Tab = 'prep' | 'live' | 'scores' | 'peers' | 'results';
const TABS: { id: Tab; num: string; label: string }[] = [
  { id: 'prep', num: '①', label: '事前準備' },
  { id: 'live', num: '②', label: '當天現場' },
  { id: 'scores', num: '③', label: '業師評分' },
  { id: 'peers', num: '④', label: '學生互評' },
  { id: 'results', num: '⑤', label: '結算輸出' },
];
const TAB_KEY = 'lab.admin.tab';

/** 資料庫還沒更新到有「發表順序」的版本時（網站先部署、schema.sql 還沒重跑），照組號順序，畫面不會壞掉 */
function normalize(ov: AdminOverview): AdminOverview {
  for (const c of COURSE_IDS) {
    const co = ov.courses[c];
    if (!Array.isArray(co.order)) co.order = co.groups.slice();
    if (typeof co.orderSet !== 'boolean') co.orderSet = false;
  }
  return ov;
}

function AdminPanel({ pw, onLogout }: { pw: string; onLogout: () => void }) {
  const live = useLive({ intervalMs: 2000 });
  const now = useNow(live.offset, 250);
  const toast = useToast();
  const confirm = useConfirm();
  const [ov, setOvRaw] = useState<AdminOverview | null>(null);
  const setOv = (next: AdminOverview) => setOvRaw(normalize(next));
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // 記住上次停在哪個分頁；預設「當天現場」
  const [tab, setTabState] = useState<Tab>(() => {
    const saved = storageGet(TAB_KEY);
    return TABS.find((t) => t.id === saved)?.id ?? 'live';
  });
  const setTab = (t: Tab) => {
    setTabState(t);
    storageSet(TAB_KEY, t);
    window.scrollTo(0, 0);
  };
  // 其他地方的按鈕要換分頁（例如「到業師評分確認得獎組」）
  useEffect(() => {
    const onTab = (e: Event) => {
      const want = (e as CustomEvent<unknown>).detail ?? storageGet(TAB_KEY);
      const t = TABS.find((x) => x.id === want);
      if (t) setTab(t.id);
    };
    window.addEventListener('lab-admin-tab', onTab);
    return () => window.removeEventListener('lab-admin-tab', onTab);
  }, []);
  const wake = useWakeLock(tab === 'live');
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 上一次抓管理員資料失敗：下面的計時器會一直重試，直到成功（不用等公開狀態變動）
  const stale = useRef(true);

  async function refresh() {
    try {
      setOv(await rpc<AdminOverview>('lab_admin_overview', { pw }));
      stale.current = false;
      setLoadError(null);
    } catch (err) {
      stale.current = true;
      if (err instanceof ApiError && err.code === 'unauthorized') onLogout();
      else setLoadError((err as Error).message);
    }
  }

  useEffect(() => {
    const id = setInterval(() => {
      if (stale.current && !refreshTimer.current) void refresh();
    }, 3000);
    return () => clearInterval(id);
  }, [pw]);

  // 公開狀態一變就（節流後）重新抓管理員資料
  useEffect(() => {
    if (refreshTimer.current) return;
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      void refresh();
    }, ov ? 1000 : 0);
  }, [live.pub]);
  useEffect(() => () => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
  }, []);

  /** 成功回傳 true；失敗時顯示錯誤並回傳 false（呼叫的人據此決定要不要清掉「未儲存」） */
  async function act(fn: string, args: Record<string, unknown>, done?: string): Promise<boolean> {
    setBusy(true);
    try {
      setOv(await rpc<AdminOverview>(fn, { pw, ...args }));
      if (done) toast.show(done);
      // 等公開狀態也更新完才放開按鈕：不然主按鈕會短暫顯示上一步，連按會按到舊的操作
      await Promise.race([live.poke(), new Promise((r) => setTimeout(r, 3000))]);
      return true;
    } catch (err) {
      toast.show((err as Error).message, 'error');
      if (err instanceof ApiError && err.code === 'unauthorized') onLogout();
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!live.pub || !ov) {
    return (
      <div class="admin">
        <div class="loading">{loadError ? `${loadError}（自動重試中…）` : '載入中…'}</div>
      </div>
    );
  }

  const ctx: AdminCtx = {
    pw,
    ov,
    pub: live.pub,
    now,
    busy,
    act,
    ask: confirm.ask,
    notify: toast.show,
    confirmOpen: confirm.open,
  };

  return (
    <div class={`admin admin-tab-${tab}`}>
      <header class="admin-header">
        <div class="admin-brand">
          <Logo tone="white" size={32} />
          <span class="admin-title">管理員</span>
        </div>
        <nav class="admin-tabs" aria-label="階段">
          {TABS.map((t) => (
            <button key={t.id} type="button" class={`admin-tab${tab === t.id ? ' on' : ''}`} aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
              <span class="admin-tab-num">{t.num}</span>
              {t.label}
            </button>
          ))}
        </nav>
        <nav class="admin-links">
          <a href="../" target="_blank" rel="noreferrer">
            學生端 →
          </a>
          <a href="../screen/" target="_blank" rel="noreferrer">
            大螢幕 →
          </a>
          {tab === 'live' && (
            <span class={`wake wake-${wake}`} title="當天頁面保持螢幕不休眠">
              {wake === 'on' ? '螢幕常亮' : wake === 'off' ? '螢幕可能會休眠' : '不支援螢幕常亮'}
            </span>
          )}
          <ConnectionDot connected={live.connected} />
          <button class="link-btn" onClick={onLogout}>
            登出
          </button>
        </nav>
      </header>
      {!live.connected && <div class="offline-banner">連線中斷，重新連線中…（按鈕先不要連按）</div>}

      <TestBar ctx={ctx} />

      {tab === 'prep' && (
        <>
          <Checklist ctx={ctx} />
          <RosterCard ov={ov} pw={pw} onApplied={(next) => setOv(next)} notify={toast.show} />
          <AccountsCard ov={ov} pw={pw} onChanged={refresh} notify={toast.show} />
          <JudgesCard ctx={ctx} />
          <EventCard ctx={ctx} />
          <OrderCard ctx={ctx} />
          <GroupsCard ov={ov} act={act} busy={busy} notify={toast.show} />
          <MaterialsCard ctx={ctx} />
          <BoardCard ov={ov} pw={pw} onChanged={(next) => setOv(next)} notify={toast.show} />
          <SlidesCard ov={ov} act={act} busy={busy} notify={toast.show} />
          <ResetCard ctx={ctx} />
        </>
      )}
      {tab === 'live' && <LiveTab ctx={ctx} />}
      {tab === 'scores' && <ScoresTab ctx={ctx} />}
      {tab === 'peers' && <PeersTab ctx={ctx} />}
      {tab === 'results' && (
        <>
          <ExportCard ctx={ctx} />
          <ResultsTab ctx={ctx} />
        </>
      )}
      {confirm.node}
      {toast.node}
    </div>
  );
}
