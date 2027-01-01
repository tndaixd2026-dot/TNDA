// 同一個網址的入口：登入 → 依身分分流。
//   學生：投資＋道具擺位＋互評　業師：評分＋投資　老師、助理、來賓：投資（放得獎卡片的助理多一頁得獎信封）　後台帳號：admin/（Login.tsx）
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { lacksWork, placementOpenAt } from '../../shared/placement.ts';
import { COURSE_IDS, ROLE_LABEL, courseLabel, type CourseId, type MeState, type PublicState } from '../../shared/types.ts';
import { rpc, storageGet, storageSet, useLive, useNow, type Live } from '../api.ts';
import { Logo, PhaseBadge } from '../ui/common.tsx';
import { peerIdle, usePeer } from '../ui/peer/store.ts';
import { sameGroup, usePlacement } from '../ui/use-placement.ts';
import { StaffPages } from './Keeper.tsx';
import { Login } from './Login.tsx';
import { Mentor } from './Mentor.tsx';
import { Peer } from './Peer.tsx';
import { Placement, PlacementEditor, useSay } from './Placement.tsx';
import { Preview, usePreview } from './Preview.tsx';
import { investIdle, Market } from './Student.tsx';

// 登入後的憑證（不是密碼）
const TOKEN_KEY = 'lab.token';
// 學生選的分頁：重新整理後留在同一頁；換人登入就忘掉
const TAB_KEY = 'lab.tab';

/** 登出：讓伺服器上的這個登入失效。還在送的投資和互評草稿先送完；沒有網路就算了 */
async function endSession(token: string) {
  await Promise.all([investIdle(), peerIdle()]);
  await rpc('lab_logout', { token });
}

/** 從助教後台過來（?login）：就算這個瀏覽器有人登入著，也先給登入頁；原本的登入留著，重新打開還在 */
const askLogin = () => new URLSearchParams(location.search).has('login');

export function Home() {
  const [token, setToken] = useState<string | null>(() => (askLogin() ? null : storageGet(TOKEN_KEY)));
  const [notice, setNotice] = useState<string | null>(null);
  const preview = usePreview();
  if (preview) return <Preview mode={preview} />;
  if (!token) {
    return (
      <Login
        notice={notice}
        onLogin={(t) => {
          storageSet(TOKEN_KEY, t);
          tabSet(null);
          if (askLogin()) history.replaceState(null, '', location.pathname);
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
        // 有 msg 的是登入已經失效，不用再登出一次
        if (msg === undefined) endSession(token).catch(() => undefined);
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
  if (live.me.role === 'staff') return <StaffPages {...props} />;
  if (live.me.role !== 'student') {
    return (
      <>
        <AppHeader live={live} now={now} onLogout={onLogout} />
        <Market {...props} />
      </>
    );
  }
  return <StudentPages {...props} pub={live.pub} me={live.me} />;
}

type StudentTab = 'invest' | 'place' | 'peer';

function tabGet(): StudentTab | null {
  try {
    const v = sessionStorage.getItem(TAB_KEY);
    return v === 'invest' || v === 'place' || v === 'peer' ? v : null;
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

/** 頒獎揭曉了、自己有名單的場次 */
function revealedFor(pub: PublicState, me: MeState): string {
  return COURSE_IDS.filter((c) => me.courses[c] && pub.courses[c].revealed).join();
}

/** 自己的場次開盤過（開盤中、封盤、揭曉）先看投資；都還沒開盤時，互評開放中就先看互評，活動前還在收道具擺位就先看道具 */
function defaultTab(pub: PublicState, me: MeState, now: number): StudentTab {
  if (COURSE_IDS.some((c) => me.courses[c] && pub.courses[c].phase !== 'pending')) return 'invest';
  if (now >= pub.event.peerOpenAt && now < pub.event.peerCloseAt) return 'peer';
  const start = pub.event.startAt.wed ?? pub.event.startAt.thu;
  // 活動當天（開始前 12 小時起）大家是來投資的
  return placementOpenAt({ open: pub.event.placementOpen, closeAt: pub.event.placementCloseAt }, now) && (start === null || now < start - 12 * 3600_000) ? 'place' : 'invest';
}

function StudentPages(props: PageProps & { pub: PublicState; me: MeState }) {
  const { token, live, now, pub, me } = props;
  const [tab, setTabState] = useState<StudentTab>(() => tabGet() ?? defaultTab(pub, me, now));
  // 互評的內容和自動存檔放在這裡：切到投資再回來不會掉資料，也會繼續存
  const peer = usePeer(token, live, pub, now, props.onLogout);
  const place = usePlacement(token, pub, me, props.onLogout);
  const [placeCourse, setPlaceCourse] = useState<CourseId | null>(null);
  // 正在填哪一組（sameGroup）；null＝沒有在填
  const [placing, setPlacing] = useState<string | null>(null);
  const [say, setSay] = useSay();
  // 填完回來：游標放到結果那裡，用鍵盤和螢幕報讀的人才接得下去
  const land = useRef(false);
  const [why, setWhy] = useState<{ at: string; text: string } | null>(null);
  function onLogout(msg?: string) {
    // 剛打的字馬上開始送，endSession 才等得到
    peer.store.flush();
    props.onLogout(msg);
  }
  const on = marketOn(pub, me);
  const dark = pub.courses[pub.active].phase === 'dark';

  // 大家的互評截止了、助教替他延長：還沒開盤前，登入後也先看互評。只在第一次拿到資料時看一次，自己選過分頁就不動
  const picked = useRef(tabGet() !== null);
  const peerReady = peer.store.data !== null;
  useEffect(() => {
    if (!peerReady || picked.current) return;
    picked.current = true;
    if (peer.todo > 0 && placing === null && COURSE_IDS.every((c) => !me.courses[c] || pub.courses[c].phase === 'pending')) setTabState('peer');
  }, [peerReady]);

  function setTab(t: StudentTab) {
    picked.current = true;
    if (t === tab) return;
    tabSet(t);
    setTabState(t);
    setWhy(null);
    window.scrollTo(0, 0);
  }

  // 看過投資頁，就不用再提醒「結果揭曉」
  const revealed = revealedFor(pub, me);
  const [seen, setSeen] = useState('');
  useEffect(() => {
    if (tab === 'invest') setSeen(revealed);
  }, [tab, revealed]);

  // 在互評頁時開盤、揭曉：投資分頁變成橘色，不強迫切過去
  const news = tab === 'invest' ? undefined : on ? (dark ? '快封盤了' : '開盤中') : revealed && revealed !== seen ? '結果揭曉' : undefined;
  const todo = peer.changed ? '組員有變' : peer.todo > 1 ? `${peer.todo} 堂沒送` : peer.todo === 1 ? '還沒送' : peer.unsent ? '改了沒送' : undefined;
  const collecting = place.data !== null && placementOpenAt(place.data, now) ? place.data.courses : [];
  const empty = collecting.filter((c) => !c.saved).length;
  const nameless = collecting.some(lacksWork);
  const placeCur = place.data?.courses.find((c) => c.course === placeCourse) ?? place.data?.courses[0];
  const filling = tab === 'place' && placing !== null && !!placeCur && placing === sameGroup(placeCur);
  function endPlacing(text: string | null) {
    land.current = true;
    setWhy(null);
    setPlacing(null);
    setSay(text);
    window.scrollTo(0, 0);
  }
  // 填到一半助教把人換到別組、移出那堂課：這一份是原本那一組的，回到摘要說清楚。at＝說給哪一組看的
  const moved = placing !== null && !!placeCur && placing !== sameGroup(placeCur);
  useEffect(() => {
    if (!moved) return;
    const from = COURSE_IDS.find((c) => placing!.startsWith(`${c}:`));
    const text = from && from !== placeCur!.course ? `你已經不在${courseLabel(from)}的名單上，剛剛填的沒有存進去。名單有錯請找助教` : '助教把你換到這一組了。你剛剛填的是原本那一組的，沒有存進去';
    setWhy({ at: sameGroup(placeCur!), text });
    setPlacing(null);
    window.scrollTo(0, 0);
  }, [moved]);
  return (
    <>
      <span class="app-sr" role="status">
        {say}
      </span>
      {filling ? (
        <PlacementEditor me={me.name} now={now} cur={placeCur!} place={place} onDone={endPlacing} />
      ) : (
        <>
          <AppHeader live={live} now={now} onLogout={onLogout} quiet={tab !== 'invest'}>
            <TabButton on={tab === 'invest'} onClick={() => setTab('invest')} label="投資" hot={!!news} hint={news} />
            <TabButton on={tab === 'place'} onClick={() => setTab('place')} label="道具" hint={empty > 1 ? `${empty} 組沒填` : empty === 1 ? '還沒填' : nameless ? '沒寫名稱' : undefined} />
            <TabButton on={tab === 'peer'} onClick={() => setTab('peer')} label="互評" hint={todo} />
          </AppHeader>
          <span class="app-sr" role="status">
            {news ? `投資${news}，可以切到投資` : null}
          </span>
          {tab === 'invest' && <Market {...props} />}
          {tab === 'place' && (
            <Placement
              me={me.name}
              now={now}
              place={place}
              course={placeCourse}
              onCourse={(c) => {
                setWhy(null);
                setPlaceCourse(c);
              }}
              onEdit={(c) => {
                setWhy(null);
                setPlacing(sameGroup(c));
              }}
              land={land}
              moved={placeCur && why?.at === sameGroup(placeCur) ? why.text : null}
            />
          )}
          {tab === 'peer' && <Peer {...props} peer={peer} onInvest={on ? () => setTab('invest') : undefined} />}
        </>
      )}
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
            {me.role !== 'student' && <span class="role-tag">{ROLE_LABEL[me.role]}</span>}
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
