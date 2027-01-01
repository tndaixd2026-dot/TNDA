// 助教後台：事前準備 → 當天現場 → 業師評分 → 學生互評 → 結算輸出，最後是各組道具擺位和 3D 預演。
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AdminMaterials } from '../../shared/score.ts';
import { COURSE_IDS, type AdminOverview } from '../../shared/types.ts';
import { BadgesCard } from './AdminBadges.tsx';
import { AccountsCard, GroupsCard, SlidesCard } from './AdminEvent.tsx';
import { LiveTab, type AdminCtx } from './AdminLive.tsx';
import { Checklist, OfficialCard, OrderCard, ResetCard, RosterCard } from './AdminPrep.tsx';
import { EventCard, ExportCard, MaterialsCard, TestBar } from './AdminExtra.tsx';
import { PeersTab } from './AdminPeers.tsx';
import { PlacementTab } from './AdminPlacement.tsx';
import { RehearsalTab } from './AdminRehearsal.tsx';
import { ResultsTab } from './AdminResults.tsx';
import { JudgesCard, ScoresTab, useScoring } from './AdminScores.tsx';
import { ADMIN_DENIED, ApiError, adminGet, adminSet, rpc, storageGet, storageSet, useLive, useNow } from '../api.ts';
import { ConnectionDot, Logo, useToast } from '../ui/common.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { useMusic } from '../ui/use-music.ts';
import { useWakeLock } from '../ui/wake.ts';

/** 後台帳號登入後拿到的憑證是 64 個十六進位字；不是的話就是備用密碼 */
const isToken = (pw: string) => /^[0-9a-f]{64}$/.test(pw);

/** ?login：這個瀏覽器有學生或業師登入著，也先給登入頁（Home.tsx）。示範版換頁不看網址 */
const LOGIN_URL = import.meta.env.MODE === 'demo' ? '../' : '../?login';

export function Admin() {
  const [pw, setPw] = useState<string | null>(adminGet);
  const [notice, setNotice] = useState<string | null>(null);
  /** 剛從後台出來：畫面整個換掉，焦點要接到新的標題 */
  const [left, setLeft] = useState(false);
  const current = useRef(pw);
  current.current = pw;
  function leave(why: string | null) {
    adminSet(null);
    setNotice(why);
    setLeft(true);
    setPw(null);
  }
  useEffect(() => {
    const on = (e: Event) => {
      // 登出前送出去、現在才回來的不算
      if (current.current && (e as CustomEvent<unknown>).detail === current.current) leave('登入過期了，請重新登入');
    };
    window.addEventListener(ADMIN_DENIED, on);
    return () => window.removeEventListener(ADMIN_DENIED, on);
  }, []);
  if (!pw) {
    return (
      <AdminLogin
        notice={notice}
        focus={left}
        onOk={(p) => {
          adminSet(p);
          setNotice(null);
          setPw(p);
        }}
      />
    );
  }
  return (
    <AdminPanel
      pw={pw}
      onLogout={() => {
        // 登出後憑證馬上失效
        if (isToken(pw)) rpc('lab_logout', { token: pw }).catch(() => undefined);
        leave(null);
      }}
    />
  );
}

/** 還沒登入：到統一的登入頁。備用密碼收在下面，帳號被鎖住時才用 */
function AdminLogin({ notice, focus, onOk }: { notice: string | null; focus: boolean; onOk: (pw: string) => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (focus) title.current?.focus();
  }, []);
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
        <div class="card login-card">
          <h1 ref={title} class="login-card-title" tabIndex={-1} aria-describedby="admin-login-text">
            助教後台
          </h1>
          <p id="admin-login-text" class="login-card-text">
            {notice ?? '用你的名字和密碼，從登入頁進來'}
          </p>
          <a class="btn btn-primary btn-lg btn-block" href={LOGIN_URL}>
            到登入頁
          </a>
          <details class="login-backup" open={location.hash === '#backup'}>
            <summary>帳號被鎖住，改用備用密碼</summary>
            <form onSubmit={submit}>
              <label class="field-label" for="admin-pw">
                備用密碼
              </label>
              <input
                ref={input}
                id="admin-pw"
                class="text-input"
                type="password"
                value={value}
                onInput={(e) => setValue((e.target as HTMLInputElement).value)}
                autocomplete="off"
                aria-invalid={error !== null}
                aria-describedby="admin-pw-error"
              />
              <p id="admin-pw-error" class="form-error" role="alert">
                {error}
              </p>
              <button class="btn btn-block" type="submit" disabled={!value || busy}>
                {busy ? '登入中…' : '進後台'}
              </button>
            </form>
          </details>
        </div>
      </main>
    </div>
  );
}

type Tab = 'prep' | 'live' | 'scores' | 'peers' | 'results' | 'placement' | 'rehearsal';
const TABS: { id: Tab; num: string; label: string }[] = [
  { id: 'prep', num: '①', label: '事前準備' },
  { id: 'live', num: '②', label: '當天現場' },
  { id: 'scores', num: '③', label: '業師評分' },
  { id: 'peers', num: '④', label: '學生互評' },
  { id: 'results', num: '⑤', label: '結算輸出' },
  { id: 'placement', num: '⑥', label: '道具擺位' },
  { id: 'rehearsal', num: '⑦', label: '3D 預演' },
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
  // 背景音樂放在最外層：負責播放的電腦換分頁也不會斷
  const music = useMusic({ pw, live, watch: tab === 'live', notify: toast.show });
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
      setLoadError((err as Error).message);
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
    music,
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
            場控台
          </a>
          <ConnectionDot connected={live.connected} />
          <button type="button" class="link-btn" onClick={() => onLogout()}>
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
        {tab === 'placement' && <PlacementTab ctx={ctx} />}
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
