// 助教後台：事前準備 → 當天現場 → 業師評分 → 學生互評 → 結算輸出，最後是 3D 預演。
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AdminMaterials } from '../../shared/score.ts';
import { COURSE_IDS, type AdminOverview } from '../../shared/types.ts';
import { BadgesCard } from './AdminBadges.tsx';
import { AccountsCard, GroupsCard, SlidesCard } from './AdminEvent.tsx';
import { LiveTab, useWakeLock, type AdminCtx } from './AdminLive.tsx';
import { Checklist, OfficialCard, OrderCard, ResetCard, RosterCard } from './AdminPrep.tsx';
import { EventCard, ExportCard, MaterialsCard, TestBar } from './AdminExtra.tsx';
import { PeersTab } from './AdminPeers.tsx';
import { RehearsalTab } from './AdminRehearsal.tsx';
import { ResultsTab } from './AdminResults.tsx';
import { JudgesCard, ScoresTab, useScoring } from './AdminScores.tsx';
import { ApiError, rpc, storageGet, storageSet, useLive, useNow } from '../api.ts';
import { ConnectionDot, Logo, useToast } from '../ui/common.tsx';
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
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  async function submit(e: Event) {
    e.preventDefault();
    if (busy || !value) return;
    setBusy(true);
    setError(null);
    try {
      await rpc('lab_admin_check', { pw: value });
      onOk(value);
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'unauthorized' ? '密碼不對，再試一次' : (err as Error).message);
      setBusy(false);
      input.current?.select();
    }
  }
  return (
    <div class="admin admin-login">
      <header class="admin-header">
        <Logo tone="white" size={36} />
      </header>
      <main>
        <form class="card login-card" onSubmit={submit}>
          <h1 class="login-card-title">助教後台</h1>
          <label class="field-label" for="admin-pw">
            後台密碼
          </label>
          <input
            ref={input}
            id="admin-pw"
            class="text-input"
            type="password"
            value={value}
            onInput={(e) => setValue((e.target as HTMLInputElement).value)}
            autocomplete="current-password"
            aria-invalid={error !== null}
            aria-describedby="admin-pw-error"
            autoFocus
          />
          <p id="admin-pw-error" class="form-error" role="alert">
            {error}
          </p>
          <button class="btn btn-primary btn-lg btn-block" type="submit" disabled={!value || busy}>
            {busy ? '登入中…' : '登入'}
          </button>
        </form>
      </main>
    </div>
  );
}

type Tab = 'prep' | 'live' | 'scores' | 'peers' | 'results' | 'rehearsal';
const TABS: { id: Tab; num: string; label: string }[] = [
  { id: 'prep', num: '①', label: '事前準備' },
  { id: 'live', num: '②', label: '當天現場' },
  { id: 'scores', num: '③', label: '業師評分' },
  { id: 'peers', num: '④', label: '學生互評' },
  { id: 'results', num: '⑤', label: '結算輸出' },
  { id: 'rehearsal', num: '⑥', label: '3D 預演' },
];
const TAB_KEY = 'lab.admin.tab';

/** 資料庫還沒更新到有「上台順序」的版本時（網站先部署、schema.sql 還沒重跑），照組號順序，畫面不會壞掉 */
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
  const main = useRef<HTMLElement>(null);
  const setTab = (t: Tab) => {
    setTabState(t);
    storageSet(TAB_KEY, t);
    window.scrollTo(0, 0);
  };
  // 頁首固定在上面：往回按 Tab 時，焦點不能躲在它後面（admin-extra.css 的 .admin-root）
  useLayoutEffect(() => {
    document.documentElement.classList.add('admin-root');
    return () => document.documentElement.classList.remove('admin-root');
  }, []);
  // 其他地方的按鈕要換分頁（例如「到業師評分確認得獎組」）
  useEffect(() => {
    const onTab = (e: Event) => {
      const want = (e as CustomEvent<unknown>).detail ?? storageGet(TAB_KEY);
      const t = TABS.find((x) => x.id === want);
      if (!t) return;
      setTab(t.id);
      // 按的那顆按鈕已經不在畫面上：焦點放到新的內容開頭
      main.current?.focus({ preventScroll: true });
    };
    window.addEventListener('lab-admin-tab', onTab);
    return () => window.removeEventListener('lab-admin-tab', onTab);
  }, []);
  // 示範版的沙盒不給用螢幕常亮，也不用提醒
  const canWake = import.meta.env.MODE !== 'demo';
  const wake = useWakeLock(canWake && tab === 'live');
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
        <main class="loading" role="status">
          {loadError ? `${loadError}（自動重試中…）` : '載入中…'}
        </main>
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
          <span class="admin-title">助教後台</span>
        </div>
        <nav class="admin-tabs" aria-label="後台分頁">
          {TABS.map((t) => (
            <button key={t.id} type="button" class={`admin-tab${tab === t.id ? ' on' : ''}`} aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
              <span class="admin-tab-num" aria-hidden="true">
                {t.num}
              </span>
              {t.label}
            </button>
          ))}
        </nav>
        <nav class="admin-links" aria-label="其他畫面">
          <a href="../" target="_blank" rel="noreferrer">
            學生端
          </a>
          <a href="../screen/" target="_blank" rel="noreferrer">
            大螢幕
          </a>
          <ConnectionDot connected={live.connected} />
          <button type="button" class="link-btn" onClick={onLogout}>
            登出
          </button>
        </nav>
      </header>
      {!live.connected && (
        <div class="offline-banner" role="alert">
          連線中斷，重新連線中…（按鈕先不要連按）
        </div>
      )}

      {/* 3D 預演和測試情境無關，把高度留給它 */}
      {tab !== 'rehearsal' && <TestBar ctx={ctx} />}

      <main ref={main} class="admin-main" tabIndex={-1}>
        <h1 class="ads-sr">助教後台：{TABS.find((t) => t.id === tab)?.label}</h1>
        {tab === 'prep' && <PrepTab ctx={ctx} pw={pw} setOv={setOv} refresh={refresh} />}
        {tab === 'live' && (
          <>
            {canWake && (wake === 'off' || wake === 'unsupported') && <p class="wake-note">螢幕可能會休眠，請到系統設定關掉自動鎖定</p>}
            <LiveTab ctx={ctx} />
          </>
        )}
        {tab === 'scores' && <ScoresTab ctx={ctx} />}
        {tab === 'peers' && <PeersTab ctx={ctx} />}
        {tab === 'rehearsal' && <RehearsalTab ctx={ctx} />}
        {tab === 'results' && (
          <>
            <ExportCard ctx={ctx} />
            <ResultsTab ctx={ctx} />
          </>
        )}
      </main>
      {confirm.node}
      {toast.node}
    </div>
  );
}

/** ① 事前準備：檢查清單和卡片用同一份業師評分、各組資料，數字才會一致 */
function PrepTab({ ctx, pw, setOv, refresh }: { ctx: AdminCtx; pw: string; setOv: (next: AdminOverview) => void; refresh: () => Promise<void> }) {
  const { ov, act, busy, notify } = ctx;
  const poll = useScoring(ctx, 5000);
  const [materials, setMaterials] = useState<AdminMaterials | null>(null);
  return (
    <>
      <Checklist ctx={ctx} sc={poll.data} materials={materials} />
      <RosterCard ov={ov} pw={pw} onApplied={setOv} notify={notify} />
      <AccountsCard ov={ov} pw={pw} onChanged={refresh} notify={notify} />
      <JudgesCard ctx={ctx} poll={poll} />
      <BadgesCard ctx={ctx} />
      <EventCard ctx={ctx} />
      <OrderCard ctx={ctx} />
      <GroupsCard ov={ov} act={act} busy={busy} notify={notify} />
      <MaterialsCard ctx={ctx} onLoaded={setMaterials} />
      <SlidesCard ov={ov} act={act} busy={busy} notify={notify} />
      <ResetCard ctx={ctx} poll={poll} />
      <OfficialCard ctx={ctx} poll={poll} />
    </>
  );
}
