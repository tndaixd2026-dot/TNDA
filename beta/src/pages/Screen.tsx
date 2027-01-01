// 現場大螢幕（65 吋橫式）：開盤中顯示走勢與排行，暗盤顯示倒數，封盤後揭曉結果。
// 一個網址兩種畫面：?led 是 LED 牆（主視覺、中場、頒獎），?tv 是電視（投資即時，中場換成 3D 場景）。
// 什麼都不加是場控台（ScreenConsole.tsx），選哪個螢幕放什麼。加 ?course=wed 或 ?course=thu 固定顯示某一場。
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { clockTime, countdown, wan } from '../../shared/format.ts';
import { longCountdown, taipeiDateTime } from '../../shared/score.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import { multiplierForRank, PRESENT_STAGES } from '../../shared/rules.ts';
import { isMusicTime, musicMoment, quietAt, type Song } from '../../shared/music.ts';
import { contentOf, SCREEN_NAME, type ScreenId } from '../../shared/screens.ts';
import {
  COURSE_IDS,
  COURSE_SHORT,
  courseLabel,
  type CourseId,
  type HistoryPoint,
  type PublicCourse,
  type PublicState,
} from '../../shared/types.ts';
import { useLive, useNow } from '../api.ts';
import { LedShow } from '../ui/AwardShow.tsx';
import { Chart } from '../ui/Chart.tsx';
import { Eyebrow, GroupName, Logo, PhaseBadge, QrCode, Swatch, THEME, ThemeTag, groupIndexMap, pad2 } from '../ui/common.tsx';
import { useFlip } from '../ui/motion.ts';
import { PayoutTable } from '../ui/Payout.tsx';
import { PresentingBar, presentingNow } from '../ui/Presenting.tsx';
import { GroupCarousel } from '../ui/Showcase.tsx';
import { AwardsView, SlideView } from '../ui/Stage.tsx';
import { KeyVisual } from '../ui/KeyVisual.tsx';
import { SongCard, useNowPlaying } from '../ui/NowPlaying.tsx';
import { useOpenMark, useShow } from '../ui/screens.ts';
import { TvBreak, useTvPage, type BreakInfo } from '../ui/TvBreak.tsx';
import { useWakeLock } from '../ui/wake.ts';
import { Count, Sparkle, Ticker, Wan, WinBar } from '../ui/y2k.tsx';
import { ScreenConsole } from './ScreenConsole.tsx';

/** 示範版建置時代入正式的分享網址（沒有就是空字串）；其他版本沒有這個值 */
declare const __DEMO_URL__: string;

/** 學生頁的網址（QR code 用）：在大螢幕頁的上一層（/…/screen/ → /…/）。示範版沒有可以分享的網址時是 null */
const JOIN_URL: string | null =
  import.meta.env.MODE === 'demo' ? __DEMO_URL__ || null : new URL('../', `${location.origin}${location.pathname}`).href;

/** 網址決定這個視窗放什麼：?led、?tv；?course=… 固定顯示某一場的盤況；都沒有就是場控台 */
function fromUrl(): ScreenId | 'market' | null {
  const params = new URLSearchParams(location.search);
  if (params.has('led')) return 'led';
  if (params.has('tv')) return 'tv';
  return params.has('course') ? 'market' : null;
}

export function Screen() {
  const [view, setView] = useState(fromUrl);
  if (view === null) return <ScreenConsole onPick={setView} />;
  if (view === 'market') return <Market />;
  return <Display key={view} id={view} />;
}

function forcedCourse(): CourseId | null {
  const forced = new URLSearchParams(location.search).get('course');
  return COURSE_IDS.find((c) => c === forced) ?? null;
}

function Market() {
  useScreenMode();
  const live = useLive({ history: true, intervalMs: 700 });
  const now = useNow(live.offset, 250);
  return <MainScreen live={live} course={forcedCourse() ?? live.pub?.active ?? 'wed'} now={now} />;
}

/** LED 牆或電視的視窗。放什麼由場控台選，沒選就跟著流程（shared/screens.ts） */
function Display({ id }: { id: ScreenId }) {
  const live = useLive({ history: true, intervalMs: 700 });
  const now = useNow(live.offset, 250);
  const course = forcedCourse() ?? live.pub?.active ?? 'wed';
  const [show] = useShow(id, live.pub?.stage.mode ?? null);
  useOpenMark(id);
  useScreenMode();
  useWakeLock(true);

  const rest = live.pub ? breakInfo(live.pub, course, now) : null;
  const content = live.pub ? contentOf(id, show, live.pub.stage.mode, rest !== null) : null;

  // 電視的中場是 3D 場景。準備好之前（或這台開不起來時）放原本的中場畫面；iframe 的位置固定，換過去時才不會重新載入
  const html = useTvPage(id === 'tv' ? (live.pub?.event.tvPage ?? null) : null);
  const [scene, setScene] = useState<boolean | null>(null);
  const resting = content === 'break';
  useEffect(() => setScene(null), [resting, html]);
  const info: BreakInfo = rest ?? { line: '', leftMs: null, first: '' };

  // 開場前、中場休息、散場有放音樂時，留一小塊放專輯封面
  const moment = live.pub ? musicMoment(live.pub, now) : '';
  const song = useNowPlaying(isMusicTime(moment) && content !== 'off');

  let body: ComponentChildren = null;
  if (content === 'off') body = <main class="screen-off" aria-label="黑畫面" />;
  else if (content === 'end') body = <KeyVisual say={{ title: '謝謝大家' }} song={song} connected={live.connected} />;
  else if (content === 'kv') body = <KeyVisual say={song && live.pub ? sayNow(live.pub, moment) : null} song={song} connected={live.connected} />;
  // 流程上還不是中場（場控自己選的）時，原本的中場畫面沒有東西可以放，用主視覺
  else if (content === 'break' && (id === 'led' || !rest)) body = <KeyVisual rest={info} song={song} connected={live.connected} />;
  else body = <MainScreen key="main" live={live} course={course} now={now} song={song} marketOnly={show === 'market'} />;
  return (
    <>
      {html !== null && resting && scene !== false && <TvBreak key="tv" html={html} info={info} song={song} connected={live.connected} ready={scene === true} onReady={setScene} />}
      {id === 'led' ? (
        <LedShow stage={live.pub?.stage ?? null} on={content === 'awards'}>
          {body}
        </LedShow>
      ) : (
        !(resting && scene === true) && body
      )}
      <FullButton id={id} />
    </>
  );
}

/** 主視覺下面有歌的時候，左邊寫現在是什麼 */
function sayNow(pub: PublicState, moment: string): { title: string; line?: string } {
  if (moment === 'break') return { title: '中場休息' };
  if (moment === 'end') return { title: '謝謝大家' };
  const at = quietAt(pub);
  return { title: '即將開場', line: at < Infinity ? `${clockTime(at)} 開場` : undefined };
}

/** 全螢幕按鈕：剛打開、滑鼠移動時才出現，投影時不會擋到畫面 */
function FullButton({ id }: { id: ScreenId }) {
  const [seen, setSeen] = useState(true);
  const [full, setFull] = useState(() => !!document.fullscreenElement);
  useEffect(() => {
    let timer = setTimeout(() => setSeen(false), 8000);
    const wake = () => {
      setSeen(true);
      clearTimeout(timer);
      timer = setTimeout(() => setSeen(false), 3000);
    };
    const change = () => setFull(!!document.fullscreenElement);
    window.addEventListener('mousemove', wake);
    window.addEventListener('keydown', wake);
    document.addEventListener('fullscreenchange', change);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('mousemove', wake);
      window.removeEventListener('keydown', wake);
      document.removeEventListener('fullscreenchange', change);
    };
  }, []);
  // 全螢幕時不留滑鼠游標在畫面上
  useEffect(() => {
    document.documentElement.classList.toggle('no-cursor', full && !seen);
    return () => document.documentElement.classList.remove('no-cursor');
  }, [full, seen]);
  if (full || !document.fullscreenEnabled) return null;
  return (
    <button type="button" class={`screen-full${seen ? ' on' : ''}`} onClick={() => document.documentElement.requestFullscreen().catch(() => undefined)}>
      {SCREEN_NAME[id]}：拖到定位後，按這裡全螢幕
    </button>
  );
}

/** 整頁的字級跟著螢幕大小（:root 的 class）：整個視窗只在最外層用一次，換畫面時才不會閃一下 */
function useScreenMode() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = 'dark';
    root.classList.add('screen-mode');
    return () => root.classList.remove('screen-mode');
  }, []);
}

/** marketOnly：頒獎時也只放投資即時 */
function MainScreen({ live, course, now, song, marketOnly }: { live: ReturnType<typeof useLive>; course: CourseId; now: number; song?: Song | null; marketOnly?: boolean }) {
  if (!live.pub)
    return (
      <main class="screen screen-loading">
        <h1>連線中…</h1>
      </main>
    );

  const pc = live.pub.courses[course];
  const points = live.history?.[course] ?? [];

  // 頒獎與業師總結：同一個網址，由管理員頁切換
  const stage = live.pub.stage;
  if ((stage.mode === 'awards' || stage.mode === 'summary') && !marketOnly) {
    const sc = stage.scene;
    const ranking = stage.mode === 'awards' && stage.scene.kind === 'ranking' ? stage.scene.course : null;
    const title = stage.mode === 'awards' ? '頒獎典禮' : '業師總結';
    return (
      <div class={`screen screen-stage stage-mode-${stage.mode} scene-${sc.kind}`}>
        <header class="screen-header">
          <div class="screen-title">
            <Logo tone="white" size={56} />
            <span class="screen-title-text">
              <span class="screen-kicker">期末提報「{THEME}」</span>
              {ranking ? <h1 class="screen-course">{courseLabel(ranking)}排名</h1> : <span class="screen-course">{title}</span>}
            </span>
          </div>
          <div class="screen-stats">
            <span class="stage-progress">
              {pad2(stage.step + 1)} / {pad2(stage.total)}
            </span>
            <span class="screen-clock">{clockTime(now)}</span>
            {!live.connected && <span class="screen-offline">重新連線中…</span>}
          </div>
        </header>
        {ranking ? (
          <ResultsView key={stage.step} pc={live.pub.courses[ranking]} points={live.history?.[ranking] ?? []} now={now} />
        ) : stage.mode === 'awards' ? (
          <AwardsView key={stage.step} scene={stage.scene} pub={live.pub} />
        ) : (
          <SlideView key={stage.step} scene={stage.scene} step={stage.step} total={stage.total} />
        )}
      </div>
    );
  }

  // 未開盤的歌放在標題右邊的空位；封盤後沒有跑馬燈，放在最下面
  const waitingSong = pc.phase === 'closed' ? song : null;
  return (
    <div class={`screen screen-phase-${pc.phase}${pc.phase !== 'closed' || waitingSong ? ' has-ticker' : ''}`}>
      <header class="screen-header">
        <div class="screen-title">
          <Logo tone={pc.phase === 'pending' ? 'black' : 'white'} size={56} />
          <span class="screen-title-text">
            <span class="screen-kicker">
              期末提報「{THEME}」 · PitchMarket
            </span>
            {/* 未開盤的大標題是 PitchMarket，其他畫面用場次當標題 */}
            {pc.phase === 'pending' ? (
              <span class="screen-course">{courseLabel(course)}</span>
            ) : (
              <h1 class="screen-course">{courseLabel(course)}</h1>
            )}
          </span>
        </div>
        <PhaseBadge phase={pc.phase} remainingMs={pc.darkEndsAt ? pc.darkEndsAt - now : undefined} />
        <div class="screen-stats">
          <span>
            已登入{' '}
            <strong>
              <Count value={pc.joined} />
            </strong>{' '}
            / {pc.students}
          </span>
          <span>
            已投完{' '}
            <strong>
              <Count value={pc.fullyInvested} />
            </strong>{' '}
            / {pc.students}
          </span>
          <span class="screen-clock">{clockTime(now)}</span>
          {!live.connected && <span class="screen-offline">重新連線中…</span>}
        </div>
      </header>

      {pc.phase === 'pending' && <PendingView pub={live.pub} pc={pc} now={now} song={song ?? null} />}
      {pc.phase === 'open' && <LiveView pc={pc} points={points} now={now} offset={live.offset} />}
      {pc.phase === 'dark' && <DarkView pc={pc} now={now} />}
      {pc.phase === 'closed' && pc.revealed && <ResultsView pc={pc} points={points} now={now} />}
      {pc.phase === 'closed' && !pc.revealed && <WaitingView pub={live.pub} pc={pc} now={now} />}
      {waitingSong ? (
        <div class="screen-song">
          <SongCard song={waitingSong} />
        </div>
      ) : (
        pc.phase !== 'closed' && <ScreenTicker pc={pc} />
      )}
    </div>
  );
}

const PAYOUT_TICKER = [
  ...PRESENT_STAGES.map((s) => `${s.label} ×${s.weight}`),
  ...[1, 2, 3].map((r) => `第 ${r} 名 ×${multiplierForRank(r)}`),
];

/** 某一場預定幾點開始：「15:00」；不是今天就連日期一起寫。沒有設定時間、或已經到了回傳 null */
function startsAt(pub: PublicState, course: CourseId, now: number): { time: string; leftMs: number } | null {
  const at = pub.event.startAt[course];
  if (at === null || at <= now) return null;
  const today = taipeiDateTime(at).split(' ')[0] === taipeiDateTime(now).split(' ')[0];
  return { time: today ? clockTime(at) : taipeiDateTime(at), leftMs: at - now };
}

/** 「VSAI 開始」「跨域開始」：英文簡稱後面空一格 */
function courseText(course: CourseId, text: string): string {
  const short = COURSE_SHORT[course];
  return `${short}${/[A-Za-z]$/.test(short) ? ' ' : ''}${text}`;
}

/** 中場休息時接下來的那一場：這一場封盤了、另一場還沒開盤 */
function nextAfterBreak(pub: PublicState, closed: CourseId): CourseId | null {
  return COURSE_IDS.find((c) => c !== closed && pub.courses[c].phase === 'pending') ?? null;
}

/** 現在是中場休息才有值：這一場封盤了還沒揭曉、另一場還沒開盤，或是已經切到下一場在等開盤 */
export function breakInfo(pub: PublicState, course: CourseId, now: number): BreakInfo | null {
  if (pub.stage.mode !== 'market') return null;
  const pc = pub.courses[course];
  let next: CourseId | null = null;
  if (pc.phase === 'closed' && !pc.revealed) next = nextAfterBreak(pub, course);
  else if (pc.phase === 'pending' && COURSE_IDS.some((c) => c !== course && pub.courses[c].phase === 'closed')) next = course;
  if (!next) return null;
  const start = startsAt(pub, next, now);
  const first = pub.event.orders[next][0];
  const name = first ? splitGroupLabel(first) : null;
  return {
    line: start ? `${start.time} ${courseText(next, '開始')}` : courseText(next, '即將開始'),
    leftMs: start && start.leftMs < 12 * 3600_000 ? start.leftMs : null,
    first: name ? name.nick || name.short : '',
  };
}

/** 底部跑馬燈：未開盤跑規則、開盤中跑各組金額、暗盤只跑提示（不含任何金額） */
function ScreenTicker({ pc }: { pc: PublicCourse }) {
  let items: ComponentChildren[];
  if (pc.phase === 'open') {
    const ranked = [...pc.groups].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
    items = ranked.map((g) => (
      <span>
        <span class="tk-rank">No.{pad2(g.rank ?? 0)}</span> {splitGroupLabel(g.id).short}{' '}
        <span class="tk-value">{wan(g.total ?? 0)} 萬</span>
      </span>
    ));
    items.push(...PAYOUT_TICKER);
  } else if (pc.phase === 'dark') {
    items = ['暗盤中', '金額隱藏', '倒數結束自動封盤', '快投完', ...PAYOUT_TICKER];
  } else {
    items = ['PitchMarket', ...(JOIN_URL ? ['掃碼加入'] : []), '每人 100 萬', '只能投別組', '可以 all in', ...PAYOUT_TICKER, '等待開盤'];
  }
  return <Ticker items={items} class={`screen-ticker ticker-${pc.phase}`} />;
}

function JoinBox({ big }: { big?: boolean }) {
  if (!JOIN_URL) return null;
  return (
    <div class={`join${big ? ' join-big' : ''}`}>
      {big && <WinBar title="JOIN.EXE" />}
      <QrCode text={JOIN_URL} label="掃碼加入" />
      <div class="join-text">
        <div class="join-title">手機掃碼加入</div>
        <div class="join-url">{JOIN_URL.replace(/^https?:\/\//, '').replace(/\/$/, '')}</div>
        <div class="join-hint">帳號和密碼看名牌背面</div>
      </div>
    </div>
  );
}

function PendingView({ pub, pc, now, song }: { pub: PublicState; pc: PublicCourse; now: number; song: Song | null }) {
  const idx = groupIndexMap(pc);
  const { darkMs } = pub;
  const start = startsAt(pub, pc.course, now);
  // 上一場剛封盤、已經切到這一場：現在是中場休息
  const isBreak = COURSE_IDS.some((c) => c !== pc.course && pub.courses[c].phase === 'closed');
  const dark = darkMs % 60_000 === 0 ? `${darkMs / 60_000} 分鐘` : `${Math.round(darkMs / 1000)} 秒`;
  return (
    <main class={`screen-pending${JOIN_URL ? '' : ' no-join'}`}>
      {/* 有放專輯封面時不能有東西疊在上面 */}
      {!song && <Sparkle class="deco-spark p1" size="5rem" color="#fff" />}
      <Sparkle class="deco-spark p2" size="2.4rem" color="#000" />
      {!song && <Sparkle class="deco-spark p3" size="3.2rem" color="#fff" />}
      <div class="pending-head">
        <ThemeTag size="lg" />
        <div class="pending-kicker">
          {isBreak ? '中場休息' : start ? '' : '等待開盤'}
          {isBreak && start && '，'}
          {start && `${start.time} ${courseText(pc.course, '開始')}`}
          {start && start.leftMs < 12 * 3600_000 && <span class="pending-left-time">還有 {longCountdown(start.leftMs)}</span>}
        </div>
      </div>
      {song && (
        <div class="pending-song">
          <SongCard song={song} />
        </div>
      )}
      <h1 class="pending-title">
        <span class="display">PitchMarket</span>
        <span class="pending-title-zh">用 100 萬，投你看好的組</span>
      </h1>
      <div class="pending-info">
        <div class="pending-left">
        <ol class="pending-rules">
          {[
            '每人 100 萬，只能投別組',
            '沒有上限，可以 all in',
            '沒投完的錢，從自己組扣',
            `最後 ${dark}暗盤，金額隱藏`,
          ].map((t, i) => (
            <li key={t}>
              <span class="rule-num">{pad2(i + 1)}</span>
              {t}
            </li>
          ))}
        </ol>
        <div class="pending-groups">
          {pc.groups.map((g) => (
            <span class="group-chip" key={g.id}>
              <GroupName id={g.id} index={idx.get(g.id) ?? 0} />
            </span>
          ))}
        </div>
        </div>
        <PayoutTable size="screen" />
      </div>
      <JoinBox big />
    </main>
  );
}

/** 某時間點各組的金額（取該時間之前最後一個點） */
function totalsAt(points: HistoryPoint[], t: number): Record<string, number> | null {
  let found: HistoryPoint | null = null;
  for (const p of points) {
    if (p.t <= t) found = p;
    else break;
  }
  return found?.totals ?? null;
}

function LiveView({
  pc,
  points,
  now,
  offset,
}: {
  pc: PublicCourse;
  points: HistoryPoint[];
  now: number;
  offset: number;
}) {
  const idx = groupIndexMap(pc);
  const boardRef = useRef<HTMLOListElement>(null);
  useFlip(boardRef);
  const ids = pc.groups.map((g) => g.id);
  const before = totalsAt(points, now - 60_000) ?? points[0]?.totals ?? {};
  const live = presentingNow(pc, now);
  const ranked = [...pc.groups].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || (idx.get(a.id) ?? 0) - (idx.get(b.id) ?? 0));
  return (
    <main class="screen-live">
      <section class="screen-chart-panel">
        <WinBar title="MARKET_CHART.EXE" />
        <PresentingBar pc={pc} now={now} size="screen" />
        <Chart groups={ids} points={points} now={now} offset={offset} live label="各組獲得金額的即時走勢" />
      </section>
      <aside class="screen-board">
        <WinBar title="RANKING.EXE" tone="orange" />
        <h2 class="board-title">
          <Eyebrow>目前排行</Eyebrow>
        </h2>
        <div class="board-head" aria-hidden="true">
          <span>名次</span>
          <span>組別</span>
          <span>金額 · 1 分鐘變化</span>
        </div>
        <ol class="board" ref={boardRef}>
          {ranked.map((g) => {
            const delta = (g.total ?? 0) - (before[g.id] ?? 0);
            const name = splitGroupLabel(g.id);
            const long = wan(g.total ?? 0).length > 6;
            return (
              <li key={g.id} data-key={g.id} class={`board-row${g.rank === 1 ? ' board-top' : ''}`}>
                <span class="board-rank">{pad2(g.rank ?? 0)}</span>
                <span class="board-name">
                  <Swatch index={idx.get(g.id) ?? 0} />
                  <span class="group-short">{name.short}</span>
                  {/* 金額位數多、放不下時不放標籤（上方「現在台上」橫條已經寫了組別與倍率） */}
                  {live?.group === g.id && !long && <span class="board-live">台上</span>}
                </span>
                {/* 時段加權會出現小數（如 71.70464 萬），位數多時字縮小，不壓到組名 */}
                <span class={`board-total${long ? ' board-total-long' : ''}`}>
                  <Wan value={g.total ?? 0} ms={350} />
                  <small>萬</small>
                </span>
                <span class="board-mult">×{multiplierForRank(g.rank ?? 99)}</span>
                <span class="board-nick">{name.nick}</span>
                <span class={`board-delta${delta > 0 ? ' up' : delta < 0 ? ' down' : ''}`}>
                  {delta === 0 ? '—' : `${delta > 0 ? '↑' : '↓'} ${wan(Math.abs(delta))} 萬`}
                </span>
              </li>
            );
          })}
        </ol>
        <JoinBox />
      </aside>
    </main>
  );
}

function DarkView({ pc, now }: { pc: PublicCourse; now: number }) {
  const left = pc.darkEndsAt ? pc.darkEndsAt - now : 0;
  return (
    <main class="screen-dark">
      <div class="dark-main">
        <Sparkle class="dark-spark" size="3rem" color="var(--tnda-orange)" />
        <div class="dark-kicker">暗盤中 · 金額隱藏</div>
        <div class={`dark-countdown${left <= 10_000 ? ' dark-final' : ''}`} role="timer" aria-live="off">
          <span key={Math.ceil(left / 1000)} class="tick">
            {countdown(left)}
          </span>
        </div>
        <div class="dark-hint">倒數結束自動封盤</div>
        {presentingNow(pc, now) ? <PresentingBar pc={pc} now={now} size="screen" /> : <PayoutTable size="screen" compact />}
        <JoinBox />
      </div>
      <GroupCarousel pc={pc} />
    </main>
  );
}

/** 封盤後、頒獎揭曉前：不顯示任何金額，輪播各組作品。另一場還沒開盤就是中場休息，寫幾點回來 */
function WaitingView({ pub, pc, now }: { pub: PublicState; pc: PublicCourse; now: number }) {
  const next = nextAfterBreak(pub, pc.course);
  const start = next && startsAt(pub, next, now);
  return (
    <main class="screen-dark screen-waiting">
      <div class="dark-main">
        <Sparkle class="dark-spark" size="3rem" color="var(--tnda-orange)" />
        {next ? (
          <>
            <div class="waiting-title">中場休息</div>
            <div class="break-next">{start ? `${start.time} ${courseText(next, '開始')}` : courseText(next, '即將開始')}</div>
            {start && start.leftMs < 12 * 3600_000 && (
              <div class="break-left" role="timer" aria-live="off">
                還有 <span>{longCountdown(start.leftMs)}</span>
              </div>
            )}
            <div class="dark-hint">{courseText(pc.course, '的結果，頒獎時公布')}</div>
          </>
        ) : (
          <>
            <div class="waiting-title">等待頒獎揭曉</div>
            {pc.closedAt && <div class="dark-hint">{clockTime(pc.closedAt)} 封盤</div>}
          </>
        )}
      </div>
      <GroupCarousel pc={pc} />
    </main>
  );
}

export function ResultsView({ pc, points, now }: { pc: PublicCourse; points: HistoryPoint[]; now: number }) {
  const results = pc.results;
  const idx = groupIndexMap(pc);
  if (!results) return <main class="screen-loading">結算中…</main>;
  const ids = pc.groups.map((g) => g.id);
  const rocket = results.groups.filter((g) => results.rocket.includes(g.group));
  const gods = results.stockGods;
  return (
    <main class="screen-results">
      <section class="awards">
        <div class="award award-rocket">
          <WinBar title="TOP_GROUP.EXE" />
          <Sparkle class="award-spark a1" size="3.4rem" color="#fff" />
          <Sparkle class="award-spark a2" size="1.8rem" color="#000" />
          <div class="award-title">
            <span class="display">Top Group</span>
            <span class="award-title-zh">一飛沖天獎</span>
          </div>
          <div class="award-winners">
            {rocket.map((g) => (
              <div key={g.group} class="award-winner">
                <GroupName id={g.group} index={idx.get(g.group) ?? 0} stacked />
                <span class="award-amount">
                  <Wan value={g.final} ms={1600} from={0} /> 萬
                </span>
              </div>
            ))}
          </div>
        </div>
        <div class="award award-god">
          <WinBar title="TOP_INVESTOR.EXE" tone="orange" />
          <Sparkle class="award-spark a1" size="3.4rem" color="var(--tnda-orange)" />
          <Sparkle class="award-spark a2" size="1.8rem" color="#000" />
          <div class="award-title">
            <span class="display">Top Investor</span>
            <span class="award-title-zh">股神獎</span>
          </div>
          <div class="award-winners">
            {gods.slice(0, 6).map((i) => (
              <div key={i.name} class="award-winner">
                <span class="award-name">{i.name}</span>
                <span class="award-sub">{splitGroupLabel(i.group).short}</span>
                <span class="award-amount">
                  報酬 <Wan value={i.payout} ms={1600} from={0} /> 萬
                </span>
              </div>
            ))}
            {gods.length > 6 && <div class="award-sub">…等 {gods.length} 人並列</div>}
            {gods.length === 0 && <div class="award-sub">{pc.godRevealed ? '無人投資' : '頒獎時公布'}</div>}
          </div>
          <div class="award-note">共 {results.investorCount} 人投資</div>
        </div>
      </section>
      <section class="final-table-panel">
        <WinBar title="FINAL_RESULTS.EXE" />
        <table class="final-table">
          <thead>
            <tr>
              <th>名次</th>
              <th>組別</th>
              <th class="num">投資總額</th>
              <th class="num">倒扣</th>
              <th class="num">最終金額</th>
              <th class="num">倍率</th>
            </tr>
          </thead>
          <tbody>
            {results.groups.map((g) => (
              <tr key={g.group} class={results.rocket.includes(g.group) ? 'row-win' : ''}>
                <td class="ft-rank">{pad2(g.rank)}</td>
                <td>
                  <GroupName id={g.group} index={idx.get(g.group) ?? 0} />
                </td>
                <td class="num">{wan(g.raw)}</td>
                <td class="num">{g.penalty > 0 ? `−${wan(g.penalty)}` : '0'}</td>
                <td class="num ft-final">{wan(g.final)}</td>
                <td class="num">×{g.multiplier}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div class="ft-note">單位：萬　倒扣＝組員沒投完的錢</div>
      </section>
      <section class="final-chart-panel">
        <WinBar title="MARKET_CHART.EXE" />
        <Chart
          groups={ids}
          points={points}
          now={now}
          live={false}
          shadeFrom={pc.darkAt}
          shadeTo={pc.closedAt}
          label="完整走勢"
        />
      </section>
      <div class="swatch-legend" aria-hidden="true">
        {pc.groups.map((g) => (
          <span key={g.id}>
            <Swatch index={idx.get(g.id) ?? 0} />
            {splitGroupLabel(g.id).short}
          </span>
        ))}
      </div>
    </main>
  );
}
