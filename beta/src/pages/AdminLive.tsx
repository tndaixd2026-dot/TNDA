// 管理員 ② 當天現場：照 1/14 的流程，一顆大按鈕一路往下按。
// 系統依目前狀態判斷「走到哪、下一步做什麼」；流程外的操作收在「備用操作」。
import { useEffect, useRef, useState } from 'preact/hooks';
import { clockTime, countdown, wan } from '../../shared/format.ts';
import { cardLines } from '../../shared/envelope.ts';
import { canGuide, GUIDE_PAGES } from '../../shared/guide.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import { PRESENT_STAGES, PRESENT_WINDOW_MS } from '../../shared/rules.ts';
import { COURSE_IDS, COURSE_SHORT, courseLabel, type AdminOverview, type CourseId, type PublicState } from '../../shared/types.ts';
import { scoreText, type AdminScoreCourse, type AdminScoring } from '../../shared/score.ts';
import { PhaseBadge, pad2, seriesColor } from '../ui/common.tsx';
import { ArmButton, type ConfirmOptions } from '../ui/confirm.tsx';
import { useLed } from '../ui/led.ts';
import { GuidePicker } from '../ui/GuidePicker.tsx';
import { LedCues } from '../ui/LedCues.tsx';
import { presentingNow, type PresentingNow } from '../ui/Presenting.tsx';
import { GUIDE_ON, useGuide } from '../ui/screens.ts';
import { useStepKeys } from '../ui/step-keys.ts';
import type { Music } from '../ui/use-music.ts';
import { EnvelopePanel, envelopesLeft } from './AdminEnvelopes.tsx';
import { MusicCard } from './AdminMusic.tsx';
import type { StageMode } from '../../shared/screens.ts';
import { PollNote, StartCard, allClean, anyPresented, forgetConfirm, goAdminTab, lostConfirm, rehearsalCount, useScoring, type Polled } from './AdminScores.tsx';

export type Act = (fn: string, args: Record<string, unknown>, done?: string) => Promise<boolean>;
export type Notify = (text: string, tone?: 'info' | 'error') => void;

export interface AdminCtx {
  pw: string;
  ov: AdminOverview;
  pub: PublicState;
  now: number;
  busy: boolean;
  act: Act;
  ask: (o: ConfirmOptions) => Promise<boolean>;
  notify: Notify;
  /** 確認框開著（鍵盤翻頁先暫停） */
  confirmOpen: boolean;
  music: Music;
}

const short = (g: string) => splitGroupLabel(g).short;
const STAGES_TEXT = PRESENT_STAGES.map((s) => `${s.label} ${s.ms / 60_000} 分 ×${s.weight}`).join('，');

/** 下一組：從最後上台的那組往後找第一個還沒上台的；後面都上過了，再從頭找漏掉的 */
export function nextGroup(order: string[], presented: Record<string, number>, liveGroup: string | null): string | null {
  let last = liveGroup;
  if (!last) {
    for (const g of order) if (presented[g] && (!last || presented[g] > presented[last])) last = g;
  }
  const start = last ? order.indexOf(last) + 1 : 0;
  return order.slice(start).find((g) => !presented[g]) ?? order.find((g) => !presented[g]) ?? null;
}

interface MainAction {
  /** 對應流程清單的哪一格 */
  key: string;
  label: string;
  hint?: string;
  tier: 1 | 2 | 3;
  /** 沒有＝不能按（例如暗盤倒數中） */
  run?: () => void;
  confirm?: ConfirmOptions;
  tone?: 'accent' | 'dark';
}

/** 走到拆信封那一步以後，多久才收「公布」：業師還沒唸完，馬上再按一下是手滑 */
const SEALED_MS = 2000;
/** 公布以後，多久才收「下一步」：「公布」連按兩下，不會把剛開始播的影片跳過去 */
const SHOWN_MS = 3000;
/** 一支得獎影片多長（55 秒）。看不到 LED 牆那邊的狀況時，用時間猜還在不在播 */
const FILM_MS = 58_000;
/** 影片還在播時按「下一步」，要在這段時間內再按一次；隔不到 BOUNCE_MS 的是手滑連按，不算 */
const TWICE_MS = 4000;
const BOUNCE_MS = 700;

export function LiveTab({ ctx }: { ctx: AdminCtx }) {
  const { ov, pub, now, busy, act, ask } = ctx;
  const st = ov.stage;
  const A = pub.active;
  const pcA = pub.courses[A];
  const courses = COURSE_IDS.filter((c) => ov.courses[c].groups.length > 0);
  const live = presentingNow(pcA, now);
  const next = nextGroup(ov.courses[A].order, pcA.presented, live?.group ?? null);
  const allClosed = courses.length > 0 && courses.every((c) => pub.courses[c].phase === 'closed');
  const angelMissing = courses.filter((c) => ov.courses[c].angel.length === 0);
  const darkLabel = pub.darkMs % 60_000 === 0 ? `${pub.darkMs / 60_000} 分鐘` : `${Math.round(pub.darkMs / 1000)} 秒`;
  // 還沒有人上台，業師卻已經有分數：一定是彩排留下的，開盤前後都要看得到
  const poll = useScoring(ctx, 5000);
  const leftover = poll.data && !anyPresented(pub) ? rehearsalCount(poll.data, allClean(pub)) : 0;

  // ---------- 操作 ----------
  const sw = (c: CourseId) => act('lab_admin_set_active', { course: c }, `已切到${courseLabel(c)}`);
  const phase = (c: CourseId, action: 'open' | 'dark' | 'close' | 'reopen', done: string) => act('lab_admin_phase', { course: c, action }, done);
  const present = (g: string | null) =>
    act('lab_admin_present', { course: A, grp: g }, g ? `${short(g)}開始報告：簡報 ×1.4` : '已停止計時');
  const stage = (action: StageMode, done: string) => act('lab_admin_stage', { action }, done);

  // 換頁一律送「跳到第幾步」：簡報筆連按、上一個請求還沒回來時多按，都只會走到同一步，不會跳過揭曉
  const sending = useRef(false);
  const latest = useRef({ step: st.step, total: st.total, busy });
  latest.current = { step: st.step, total: st.total, busy };
  const sealed = st.mode === 'awards' && st.scene.kind === 'envelope' ? st.scene : null;
  // 剛走到這一步，先不收往前的（按鈕也會變灰）。已經公布過、按「上一步」回來的信封不用等
  const arrived = useRef({ key: '', until: 0, film: 0 });
  const [led, askLed] = useLed();
  const here = `${st.mode}:${st.step}`;
  if (arrived.current.key !== here) {
    const pc = sealed && pub.courses[sealed.course];
    const open = pc && (sealed.award === 'angel' ? pc.angel !== null : sealed.award === 'rocket' ? pc.revealed : pc.godRevealed);
    const shown = st.mode === 'awards' && (st.scene.kind === 'angel' || st.scene.kind === 'rocket' || st.scene.kind === 'stockgod');
    // 影片只有從「公布」走過來才會播
    const films = arrived.current.key === `${st.mode}:${st.step - 1}` && (st.scene?.kind === 'angel' || st.scene?.kind === 'rocket') ? st.scene.groups.length : 0;
    arrived.current = {
      key: here,
      until: Date.now() + (sealed ? (open ? 0 : SEALED_MS) : shown ? SHOWN_MS : 0),
      film: films ? Date.now() + FILM_MS * films : 0,
    };
  }
  const held = Date.now() < arrived.current.until;
  // LED 牆的視窗在這個瀏覽器、也走到這一步、放了這一組的影片，才聽它的；不然（在別台電腦、還沒跟上、只是開來看的）用時間猜
  const filming = led?.step === st.step && led.again ? led.film !== null : Date.now() < arrived.current.film;
  const filmingNow = useRef(filming);
  filmingNow.current = filming;
  const pressed = useRef(0);
  async function go(step: number) {
    const cur = latest.current;
    if (sending.current || cur.busy || step < 0 || step >= cur.total || step === cur.step) return;
    if (step > cur.step && Date.now() < arrived.current.until) return;
    if (step > cur.step && filmingNow.current) {
      const gap = Date.now() - pressed.current;
      if (gap < BOUNCE_MS) return;
      if (gap > TWICE_MS) {
        pressed.current = Date.now();
        ctx.notify('影片還在播，再按一次就會換到下一個獎');
        return;
      }
    }
    pressed.current = 0;
    sending.current = true;
    try {
      await act('lab_admin_stage', { action: 'goto', step });
    } finally {
      sending.current = false;
    }
  }

  // 開盤前的投資說明。這台電腦的場控台選過的話，照那一頁（src/ui/screens.ts）
  const guide = useGuide(pub);
  const market = st.mode === 'market' || st.mode === 'guide';
  async function showGuide(page: number | null) {
    const ok = await act('lab_admin_stage', page === null ? { action: 'market' } : { action: 'guide', step: page });
    if (ok) guide.pick(undefined);
  }

  /** 頒獎、總結才有上一步、下一步 */
  const stepping = st.mode === 'awards' || st.mode === 'summary';
  useStepKeys(stepping && !ctx.confirmOpen, (by) => void go(latest.current.step + by));

  // ---------- 下一步是什麼 ----------
  const unrevealed = courses.filter((c) => pub.courses[c].phase === 'closed' && !ov.courses[c].godRevealed);
  const unrevealedText = `${unrevealed.map(courseLabel).join('、')}的結果還沒在頒獎揭曉，切過去會立刻公開到所有手機（不能收回）`;
  const endAction: MainAction = {
    key: 'end',
    label: '散場 →',
    hint: '兩個螢幕都換成主視覺，可以再放音樂',
    tier: unrevealed.length ? 3 : 1,
    confirm: { title: '現在散場？', body: unrevealedText, ok: '散場', tone: 'danger' },
    run: () => void stage('end', '大螢幕：散場'),
  };
  const summaryAction = (): MainAction =>
    ov.slides.length === 0
      ? endAction
      : {
          key: 'summary',
          label: '業師總結 →',
          hint: '大螢幕播放總結投影片',
          tier: unrevealed.length ? 3 : 1,
          confirm: {
            title: '切到業師總結？',
            body: unrevealedText,
            ok: '切到業師總結',
            tone: 'danger',
          },
          run: () => void stage('summary', '大螢幕：業師總結'),
        };

  let main: MainAction | null = null;
  if (sealed) {
    const { award, course } = sealed;
    const envelope = ov.courses[course].envelopes.find((e) => e.award === award);
    const winners = envelope ? cardLines(course, envelope) : [];
    main = {
      key: 'awards',
      label: '公布 →',
      hint:
        winners.length > 1
          ? `${winners.length} ${award === 'stockgod' ? '人' : '組'}同分，全部唸完再按：${winners.join('、')}`
          : winners.length > 0
            ? `業師唸完再按：${winners[0]}`
            : '還沒確認得獎組，公布會是空的',
      tier: 1,
      run: () => void go(st.step + 1),
    };
  } else if (st.mode === 'awards') {
    main =
      st.step < st.total - 1
        ? { key: 'awards', label: '下一步 →', hint: `${filming ? '影片播完再按：' : ''}${st.awardLabels[st.step + 1]}`, tier: 1, run: () => void go(st.step + 1) }
        : summaryAction();
  } else if (st.mode === 'summary') {
    main =
      st.step < st.total - 1
        ? { key: 'summary', label: '下一頁 →', hint: st.slideLabels[st.step + 1], tier: 1, run: () => void go(st.step + 1) }
        : endAction;
  } else if (st.mode === 'end') {
    main = { key: 'end', label: '散場', hint: '要放音樂按下面的「播放」；要看排行榜到「備用操作」切回', tier: 1 };
  } else if (courses.length === 0) {
    main = null;
  } else if (!courses.includes(A)) {
    const to = courses.find((c) => pub.courses[c].phase !== 'closed') ?? courses[0];
    main = { key: `${to}:switch`, label: `切到${courseLabel(to)}`, tier: 1, run: () => void sw(to) };
  } else if (pcA.phase === 'pending') {
    main = {
      key: `${A}:open`,
      label: `開盤`,
      hint: `${guide.page === null ? '' : '說明講完再按 · '}${courseLabel(A)} · 已登入 ${pcA.joined} / ${pcA.students} 人`,
      tier: leftover ? 3 : 2,
      confirm: {
        title: `業師還有 ${leftover} 筆彩排分數`,
        body: '正式場要先按「開始正式評分」清掉再開盤。還在彩排的話可以直接開盤',
        ok: '直接開盤',
        cancel: '先不要',
      },
      run: () => void phase(A, 'open', '已開盤'),
    };
  } else if (pcA.phase === 'open') {
    if (next) {
      const pos = ov.courses[A].order.indexOf(next) + 1;
      main = {
        key: `${A}:g:${next}`,
        label: `▶ ${short(next)}上台`,
        hint: live?.stage
          ? `${short(live.group)}還在${live.stage.label}（剩 ${countdown(live.leftMs)}）`
          : `第 ${pos} / ${ov.courses[A].order.length} 組 · 按下開始計時`,
        // 上一組還在加權時段內就換組：多一次確認，避免手滑
        tier: live?.stage ? 2 : 1,
        run: () => void present(next),
      };
    } else {
      main = {
        key: `${A}:dark`,
        label: `進入暗盤 · ${darkLabel}`,
        // 最後一組還沒講完就按：會在台上封盤，要先問清楚
        hint: live?.stage ? `${short(live.group)}還在${live.stage.label}（剩 ${countdown(live.leftMs)}），結束後再按` : '倒數結束自動封盤',
        tier: live?.stage ? 3 : 2,
        confirm: live?.stage
          ? {
              title: '最後一組還沒結束，現在進暗盤？',
              body: `${short(live.group)}還在${live.stage.label}。進暗盤 ${darkLabel}後自動封盤，業師分數也會一起鎖定`,
              ok: '進入暗盤',
              cancel: '先不要',
            }
          : undefined,
        tone: 'dark',
        run: () => void phase(A, 'dark', '已進入暗盤'),
      };
    }
  } else if (pcA.phase === 'dark') {
    main = { key: `${A}:close`, label: '暗盤倒數中…', hint: '時間到自動封盤', tier: 1 };
  } else {
    const rest = courses.filter((c) => pub.courses[c].phase !== 'closed');
    if (rest.length) {
      main = { key: `${rest[0]}:switch`, label: `切到${courseLabel(rest[0])}`, hint: '這一場的結果保密，頒獎時才揭曉', tier: 1, run: () => void sw(rest[0]) };
    } else if (unrevealed.length === 0) {
      main = summaryAction();
    } else if (angelMissing.length) {
      // 先確認得獎組才輪到頒獎；真的來不及，「備用操作」裡還是可以直接開始
      main = {
        key: 'angel',
        label: '確認得獎組 →',
        hint: `天使投資獎還差 ${angelMissing.map((c) => COURSE_SHORT[c]).join('、')}`,
        tier: 1,
        run: () => goAdminTab('scores'),
      };
    } else {
      const envs = envelopesLeft(ov, courses);
      main = { key: 'awards', label: '開始頒獎', hint: envs > 0 ? `還有 ${envs} 個得獎信封沒放好` : '大螢幕切到頒獎典禮', tier: 2, run: () => void stage('awards', '大螢幕：頒獎典禮') };
    }
  }

  return (
    <div class="live">
      <div class="live-main">
        <NowPanel ctx={ctx} courses={courses} live={live} next={next} guide={guide.page} />
        {main && <MainButton a={main} busy={busy || (stepping && held)} ask={ask} />}
        {GUIDE_ON && courses.includes(A) && canGuide(pub) && (
          <section class="card guide-card" aria-labelledby="guide-title">
            <h2 id="guide-title" class="live-h">投資說明</h2>
            <p class="muted">LED 牆和電視一起換頁，簡報筆、鍵盤 ← → 也可以。講完按「開盤」</p>
            <GuidePicker page={guide.page} busy={busy} paused={ctx.confirmOpen} btn="btn" pick={(p) => void showGuide(p)} />
          </section>
        )}
        {market && leftover > 0 && poll.data && <StartCard ctx={ctx} poll={poll} sc={poll.data} />}
        {stepping && (
          <div class="live-prev">
            <button class="btn btn-lg btn-outline" disabled={busy || st.step === 0} onClick={() => void go(st.step - 1)}>
              ← 上一步
            </button>
            <span class="muted">簡報筆、鍵盤 ← → 也可以</span>
          </div>
        )}
        <LedCues stage={st} led={led} ask={askLed} btn="btn btn-lg btn-outline" />
        {market && allClosed && <AngelPicker ctx={ctx} poll={poll} courses={courses} />}
        {(market || st.mode === 'awards') && <EnvelopePanel ctx={ctx} courses={courses} />}
        {market && courses.includes(A) && (pcA.phase === 'pending' || pcA.phase === 'open' || pcA.phase === 'dark') && (
          <Participation ctx={ctx} c={A} remind={(pcA.phase === 'open' && !next) || pcA.phase === 'dark'} />
        )}
        <MusicCard ctx={ctx} />
        <Backup ctx={ctx} courses={courses} live={live} next={next} sw={sw} phase={phase} present={present} stage={stage} />
      </div>
      <Timeline ctx={ctx} courses={courses} nowKey={main?.key ?? null} live={live} sw={sw} present={present} />
    </div>
  );
}

function MainButton({ a, busy, ask }: { a: MainAction; busy: boolean; ask: AdminCtx['ask'] }) {
  const cls = `main-action${a.tone === 'dark' ? ' main-dark' : ''}`;
  const body = (
    <>
      <span class="main-label">{a.label}</span>
      {a.hint && <span class="main-hint">{a.hint}</span>}
    </>
  );
  if (!a.run) {
    return (
      <button type="button" class={`${cls} main-idle`} disabled>
        {body}
      </button>
    );
  }
  if (a.tier === 2) {
    return (
      <ArmButton class={cls} disabled={busy} onConfirm={a.run}>
        {body}
      </ArmButton>
    );
  }
  const run = a.run;
  return (
    <button
      type="button"
      class={cls}
      disabled={busy}
      onClick={async () => {
        if (a.tier === 3 && a.confirm && !(await ask(a.confirm))) return;
        run();
      }}
    >
      {body}
    </button>
  );
}

// ---------- 現在狀態（大字） ----------

function NowPanel({ ctx, courses, live, next, guide }: { ctx: AdminCtx; courses: CourseId[]; live: PresentingNow | null; next: string | null; guide: number | null }) {
  const { ov, pub, now } = ctx;
  const st = ov.stage;
  const A = pub.active;
  const pc = pub.courses[A];

  if (st.mode === 'end') {
    return (
      <section class="now now-stage">
        <div class="now-kicker">散場</div>
        <div class="now-big">謝謝大家</div>
      </section>
    );
  }
  if (guide !== null) {
    return (
      <section class="now now-stage">
        <div class="now-kicker">
          投資說明 · {pad2(guide + 1)} / {pad2(GUIDE_PAGES.length)}
        </div>
        <div class="now-big">{GUIDE_PAGES[guide]}</div>
      </section>
    );
  }
  if (st.mode === 'awards' || st.mode === 'summary') {
    const labels = st.mode === 'awards' ? st.awardLabels : st.slideLabels;
    return (
      <section class="now now-stage">
        <div class="now-kicker">
          {st.mode === 'awards' ? '頒獎典禮' : '業師總結'} · {pad2(st.step + 1)} / {pad2(st.total)}
        </div>
        <div class="now-big">{labels[st.step] ?? ''}</div>
      </section>
    );
  }
  if (courses.length === 0) {
    return (
      <section class="now">
        <div class="now-big">還沒有名單</div>
        <div class="now-sub">到「① 事前準備」匯入名單</div>
      </section>
    );
  }
  const head = (
    <div class="now-kicker">
      {courseLabel(A)} <PhaseBadge phase={pc.phase} />
    </div>
  );
  if (pc.phase === 'dark') {
    return (
      <section class="now now-dark">
        {head}
        <div class="now-sub">暗盤倒數</div>
        <div class="now-clock">{pc.darkEndsAt ? countdown(pc.darkEndsAt - now) : '--:--'}</div>
      </section>
    );
  }
  if (pc.phase === 'closed') {
    return (
      <section class="now">
        {head}
        <div class="now-big">已封盤</div>
        <div class="now-sub">{ov.courses[A].godRevealed ? '結果已在頒獎揭曉' : '結果保密，頒獎時才揭曉'}</div>
      </section>
    );
  }
  if (pc.phase === 'pending') {
    return (
      <section class="now">
        {head}
        <div class="now-big">等待開盤</div>
        <div class="now-sub">
          已登入 <strong>{pc.joined}</strong> / {pc.students} 人
        </div>
      </section>
    );
  }
  if (live) {
    const idx = ov.courses[A].groups.indexOf(live.group);
    const { short: s, nick } = splitGroupLabel(live.group);
    const i = live.stage ? PRESENT_STAGES.indexOf(live.stage) : PRESENT_STAGES.length;
    return (
      <section class="now now-live">
        {head}
        <div class="now-group">
          <span class="swatch" style={{ background: seriesColor(Math.max(0, idx)) }} aria-hidden="true" />
          {s}
          {nick && <small>{nick}</small>}
        </div>
        <div class="now-stage-row">
          <span class="now-stage-name">{live.stage ? `${live.stage.label} ×${live.weight}` : '講評結束 · ×1'}</span>
          {live.stage && <span class="now-clock">{countdown(live.leftMs)}</span>}
        </div>
        {/* 時段列：點別的時段（再按一次確認）就直接跳過去，從那個時段開頭重新計時 */}
        <ol class="now-track">
          {PRESENT_STAGES.map((stg, j) => {
            const start = PRESENT_STAGES.slice(0, j).reduce((sum, x) => sum + x.ms, 0);
            const fill = Math.min(1, Math.max(0, (live.elapsedMs - start) / stg.ms));
            const body = (
              <>
                <span class="now-fill" style={{ width: `${fill * 100}%` }} />
                <span class="now-seg">
                  {stg.label}
                  <span class="now-min"> {stg.ms / 60_000} 分</span>
                </span>
              </>
            );
            return (
              <li key={stg.key} class={j === i ? 'on' : j < i ? 'done' : ''} style={{ flexGrow: stg.ms / PRESENT_WINDOW_MS }}>
                {j === i ? (
                  <div class="now-seg-box" title="目前時段">
                    {body}
                  </div>
                ) : (
                  <ArmButton
                    class="now-seg-box now-jump"
                    disabled={ctx.busy}
                    armedText={`跳到${stg.label}？`}
                    onConfirm={() =>
                      void ctx.act('lab_admin_present_jump', { course: A, stage: stg.key }, `${s}跳到${stg.label}：×${stg.weight}`)
                    }
                  >
                    {body}
                  </ArmButton>
                )}
              </li>
            );
          })}
        </ol>
        <div class="now-track-hint">點時段可直接跳過去</div>
      </section>
    );
  }
  return (
    <section class="now">
      {head}
      <div class="now-big">開盤中</div>
      <div class="now-sub">{next ? `下一組：${short(next)}` : '全部報告完畢'}</div>
    </section>
  );
}

// ---------- 封盤前提醒：還有誰沒投完 ----------

function Participation({ ctx, c, remind }: { ctx: AdminCtx; c: CourseId; remind: boolean }) {
  const students = ctx.ov.courses[c].students;
  const joined = students.filter((s) => s.joined).length;
  const done = students.filter((s) => s.remaining === 0).length;
  const unfinished = students
    .filter((s) => s.joined && s.remaining > 0)
    .sort((a, b) => b.remaining - a.remaining || a.name.localeCompare(b.name, 'zh-Hant'));
  const [open, setOpen] = useState(false);
  const show = remind || open;
  return (
    <section class={`part${remind && unfinished.length ? ' part-remind' : ''}`}>
      <div class="part-row">
        <span>
          已登入 <strong>{joined}</strong> / {students.length}
        </span>
        <span>
          已投完 <strong>{done}</strong> / {students.length}
        </span>
        {unfinished.length > 0 ? (
          <button type="button" class="part-toggle" onClick={() => setOpen(!open)} aria-expanded={show}>
            {remind ? '⚠ ' : ''}還有 <strong>{unfinished.length}</strong> 人沒投完 {remind ? '' : show ? '▴' : '▾'}
          </button>
        ) : (
          joined > 0 && <span class="part-ok">登入的人都投完了</span>
        )}
      </div>
      {remind && unfinished.length > 0 && <div class="part-warn">封盤時沒投完的錢，會從他自己那組倒扣</div>}
      {show && unfinished.length > 0 && (
        <ul class="part-list" tabIndex={0} aria-label="還沒投完的人">
          {unfinished.map((s) => (
            <li key={s.name}>
              <strong>{s.name}</strong>
              <span>{short(s.group)}</span>
              <span class="part-left">剩 {wan(s.remaining)} 萬</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------- 頒獎前：天使投資獎（業師評分） ----------

function AngelPicker({ ctx, poll, courses }: { ctx: AdminCtx; poll: Polled<AdminScoring>; courses: CourseId[] }) {
  const { ov, act, busy } = ctx;
  const sc = poll.data;
  async function toggle(c: CourseId, g: string) {
    const cur = ov.courses[c].angel;
    const nextSel = cur.includes(g) ? cur.filter((x) => x !== g) : [...cur, g];
    const ok = await act(
      'lab_admin_angel',
      { course: c, groups: nextSel },
      nextSel.length ? `${courseLabel(c)}天使投資獎：${nextSel.map(short).join('、')}` : `${courseLabel(c)}天使投資獎：已清除`,
    );
    if (ok) forgetConfirm(c);
  }
  const allSet = courses.every((c) => ov.courses[c].angel.length > 0);
  return (
    <section class="angel-live">
      <h2 class="live-h">TNDA 天使投資獎 · 業師評分結果</h2>
      <PollNote poll={poll} />
      {sc && (
        <ul class="ads-sum">
          {courses.map((c) => (
            <li key={c}>
              <span class="angel-live-course">{courseLabel(c)}</span>
              <AngelSummary co={sc.courses[c]} lost={lostConfirm(c, sc.courses[c])} />
            </li>
          ))}
        </ul>
      )}
      {/* 還沒確認時，上面最大顆的按鈕就會帶過去 */}
      {allSet && (
        <button type="button" class="btn ads-btn ads-sum-go" onClick={() => goAdminTab('scores')}>
          看業師評分
        </button>
      )}
      <details class="backup">
        <summary>備用：手動選獎</summary>
        <p class="ads-text">業師評分不能用時才用。點選得獎組，可以並列</p>
        {courses.map((c) => (
          <div key={c} class="angel-live-row ads-manual-row">
            <span class="angel-live-course">{courseLabel(c)}</span>
            <div class="angel-live-groups">
              {ov.courses[c].groups.map((g, i) => {
                const on = ov.courses[c].angel.includes(g);
                return (
                  <button key={g} type="button" class={`angel-live-btn${on ? ' on' : ''}`} aria-pressed={on} disabled={busy} onClick={() => void toggle(c, g)}>
                    <span class="swatch" style={{ background: seriesColor(i) }} aria-hidden="true" />
                    {on ? '★ ' : ''}
                    {short(g)}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </details>
    </section>
  );
}

/** 一場的結果一行：確認了沒、最高分是誰、還有誰沒評完 */
function AngelSummary({ co, lost }: { co: AdminScoreCourse; lost: string | null }) {
  const names = (list: string[]) => list.map(short).join('、');
  if (co.confirmedAt !== null) {
    return (
      <span>
        <strong>{names(co.angel)}</strong> <span class="ads-tag ads-tag-ink">已確認</span>
      </span>
    );
  }
  if (co.angel.length > 0) {
    return (
      <span>
        <strong>{names(co.angel)}</strong> <span class="ads-tag">手動選的</span>
      </span>
    );
  }
  const top = co.groups.find((g) => g.group === co.leaders[0])?.angelAvg ?? null;
  return (
    <span>
      {top === null ? (
        <strong>還沒有分數</strong>
      ) : (
        <>
          <strong>{names(co.leaders)}</strong> {co.leaders.length > 1 ? `同分 ${scoreText(top)}，請業師討論` : `最高 ${scoreText(top)}`}
        </>
      )}
      {co.missing.length > 0 ? (
        <span class="ads-sum-warn">還沒評完：{co.missing.map((m) => m.name).join('、')}</span>
      ) : (
        <span class="ads-sum-warn">{lost ? `分數或業師名單有變動，${short(lost)}要重新確認` : '還沒確認得獎組'}</span>
      )}
    </span>
  );
}

// ---------- 備用操作（平常收起來） ----------

function Backup({
  ctx,
  courses,
  live,
  next,
  sw,
  phase,
  present,
  stage,
}: {
  ctx: AdminCtx;
  courses: CourseId[];
  live: PresentingNow | null;
  next: string | null;
  sw: (c: CourseId) => Promise<boolean>;
  phase: (c: CourseId, action: 'open' | 'dark' | 'close' | 'reopen', done: string) => Promise<boolean>;
  present: (g: string | null) => Promise<boolean>;
  stage: (action: StageMode, done: string) => Promise<boolean>;
}) {
  const { ov, pub, busy, ask } = ctx;
  const A = pub.active;
  const pc = pub.courses[A];
  const st = ov.stage;
  const reopenTo = ov.courses[A].reopenTo;
  const reopenLeft = ov.courses[A].reopenDarkLeftMs;
  const reopenLabel = reopenTo === 'dark' && reopenLeft ? `暗盤（剩 ${countdown(reopenLeft)}）` : '開盤中';
  const darkLabel = pub.darkMs % 60_000 === 0 ? `${pub.darkMs / 60_000} 分鐘` : `${Math.round(pub.darkMs / 1000)} 秒`;

  async function guarded(o: ConfirmOptions, fn: () => Promise<unknown>) {
    if (await ask(o)) await fn();
  }
  const other = courses.find((c) => c !== A);
  const unrevealed = courses.filter((c) => pub.courses[c].phase === 'closed' && !ov.courses[c].godRevealed);
  const notClosed = courses.filter((c) => pub.courses[c].phase !== 'closed');
  const noAngel = courses.filter((c) => pub.courses[c].phase === 'closed' && ov.courses[c].angel.length === 0);
  const awardsWarn = [
    ...(notClosed.length ? [`${notClosed.map(courseLabel).join('、')}還沒封盤，不會頒到`] : []),
    ...(noAngel.length ? [`${noAngel.map(courseLabel).join('、')}還沒確認天使投資獎，頒到那一步會是空的`] : []),
  ];

  return (
    <details class="backup">
      <summary>備用操作（出狀況才用）</summary>
      <div class="backup-grid">
        <div class="backup-group">
          <span class="backup-label">報告計時</span>
          <button
            class="btn"
            disabled={busy || !live}
            onClick={() => guarded({ title: `停止${live ? short(live.group) : ''}的計時？`, body: '之後投給這組的錢 ×1', ok: '停止計時' }, () => present(null))}
          >
            停止計時
          </button>
        </div>
        <div class="backup-group">
          <span class="backup-label">盤況 · {courseLabel(A)}</span>
          <button
            class="btn"
            disabled={busy || pc.phase !== 'open' || !next}
            onClick={() =>
              guarded(
                { title: '提早進入暗盤？', body: `還有組別沒上台（下一組：${next ? short(next) : ''}），${darkLabel}後自動封盤`, ok: '進入暗盤' },
                () => phase(A, 'dark', '已進入暗盤'),
              )
            }
          >
            提早進入暗盤
          </button>
          <button
            class="btn btn-danger"
            disabled={busy || (pc.phase !== 'open' && pc.phase !== 'dark')}
            onClick={() =>
              guarded({ title: `立即封盤${courseLabel(A)}？`, body: '不等倒數，馬上結算。誤按可以「取消封盤」', ok: '立即封盤', tone: 'danger' }, () =>
                phase(A, 'close', '已封盤'),
              )
            }
          >
            立即封盤
          </button>
          <button
            class="btn"
            disabled={busy || pc.phase !== 'closed'}
            onClick={() =>
              guarded({ title: '取消封盤？', body: `回到${reopenLabel}，大家可以繼續投，原本的投資都在${st.mode === 'market' ? '' : '。大螢幕會回到盤況畫面，頒獎要重新開始'}`, ok: '取消封盤', cancel: '先不要' }, () => phase(A, 'reopen', `已回到${reopenLabel}`))
            }
          >
            取消封盤
          </button>
        </div>
        {other && (
          <div class="backup-group">
            <span class="backup-label">場次（手機與大螢幕顯示哪一場）</span>
            <button
              class="btn"
              disabled={busy}
              onClick={() =>
                guarded(
                  {
                    title: `切到${courseLabel(other)}？`,
                    body: pc.phase === 'open' || pc.phase === 'dark' ? `${courseLabel(A)}還在進行中（${pc.phase === 'dark' ? '暗盤' : '開盤中'}），切走後倒數照樣進行` : undefined,
                    ok: `切到${courseLabel(other)}`,
                  },
                  () => sw(other),
                )
              }
            >
              切到{courseLabel(other)}
            </button>
          </div>
        )}
        <div class="backup-group">
          <span class="backup-label">大螢幕畫面</span>
          <button
            class="btn"
            disabled={busy || st.mode === 'market'}
            onClick={() => guarded({ title: '大螢幕切回盤況畫面？', body: '已揭曉的場次會顯示完整排名', ok: '切回盤況畫面' }, () => stage('market', '大螢幕：盤況畫面'))}
          >
            盤況畫面
          </button>
          <button
            class="btn"
            disabled={busy}
            onClick={() =>
              guarded(
                {
                  title: st.mode === 'awards' ? '頒獎從頭開始？' : '開始頒獎？',
                  body: awardsWarn.length ? awardsWarn.map((w) => <div key={w}>{w}</div>) : undefined,
                  ok: '開始頒獎',
                },
                () => stage('awards', '大螢幕：頒獎典禮'),
              )
            }
          >
            {st.mode === 'awards' ? '頒獎從頭開始' : '頒獎典禮'}
          </button>
          <button
            class="btn"
            disabled={busy || ov.slides.length === 0}
            onClick={() =>
              guarded(
                {
                  title: '切到業師總結？',
                  body: unrevealed.length ? `${unrevealed.map(courseLabel).join('、')}的結果還沒揭曉，切過去會立刻公開到所有手機（不能收回）` : undefined,
                  ok: '切到業師總結',
                  tone: unrevealed.length ? 'danger' : 'accent',
                },
                () => stage('summary', '大螢幕：業師總結'),
              )
            }
          >
            {st.mode === 'summary' ? '總結從第一頁開始' : '業師總結'}
          </button>
          <button
            class="btn"
            disabled={busy || st.mode === 'end'}
            onClick={() =>
              guarded(
                {
                  title: '現在散場？',
                  body: unrevealed.length ? `${unrevealed.map(courseLabel).join('、')}的結果還沒揭曉，切過去會立刻公開到所有手機（不能收回）` : '兩個螢幕都換成主視覺',
                  ok: '散場',
                  tone: unrevealed.length ? 'danger' : 'accent',
                },
                () => stage('end', '大螢幕：散場'),
              )
            }
          >
            散場
          </button>
        </div>
      </div>
    </details>
  );
}

// ---------- 右側：整天的流程進度 ----------

function Timeline({
  ctx,
  courses,
  nowKey,
  live,
  sw,
  present,
}: {
  ctx: AdminCtx;
  courses: CourseId[];
  nowKey: string | null;
  live: PresentingNow | null;
  sw: (c: CourseId) => Promise<boolean>;
  present: (g: string | null) => Promise<boolean>;
}) {
  const { ov, pub, now, busy, ask } = ctx;
  const st = ov.stage;
  const A = pub.active;
  /** 一格的樣子；狀態也寫給報讀軟體聽（畫面上是底色和打勾） */
  const item = (done: boolean, key: string, on = false) => ({
    class: `tl-item${done ? ' done' : ''}${on ? ' on' : ''}${nowKey === key ? ' next' : ''}`,
    'aria-current': on ? ('step' as const) : undefined,
  });
  const status = (done: boolean, key: string, on = false) => {
    const text = on ? '進行中' : nowKey === key ? '下一步' : done ? '已完成' : '';
    return text && <span class="ads-sr">（{text}）</span>;
  };
  const allRevealed = courses.length > 0 && courses.every((c) => ov.courses[c].godRevealed);
  const allAngel = courses.every((c) => ov.courses[c].angel.length > 0);
  const sumDone = st.mode === 'end' || (st.mode === 'summary' && st.step === st.total - 1);
  const nowRef = useRef<HTMLOListElement>(null);
  // 進度清單自動捲到「現在」那一格。只捲清單自己：scrollIntoView 會連整頁一起捲，手機一打開就跑到最下面
  useEffect(() => {
    const item = nowRef.current?.querySelector<HTMLElement>('.tl-item.next, .tl-item.on');
    const box = item?.closest<HTMLElement>('.timeline');
    if (!item || !box || box.scrollHeight <= box.clientHeight + 1) return;
    const a = item.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (a.top < b.top) box.scrollTop -= b.top - a.top;
    else if (a.bottom > b.bottom) box.scrollTop += a.bottom - b.bottom;
  }, [nowKey]);

  return (
    <aside class="timeline" aria-label="當天流程">
      <ol ref={nowRef}>
        {courses.map((c) => {
          const pc = pub.courses[c];
          const order = ov.courses[c].order;
          const active = c === A;
          return (
            <li key={c} class={`tl-course${active ? ' active' : ''}${active && pc.phase !== 'closed' ? ' tl-can' : ''}`}>
              <button
                type="button"
                class={`tl-head${nowKey === `${c}:switch` ? ' next' : ''}`}
                disabled={busy || active}
                onClick={async () => {
                  const cur = pub.courses[A];
                  const ok = await ask({
                    title: `切到${courseLabel(c)}？`,
                    body: cur.phase === 'open' || cur.phase === 'dark' ? `${courseLabel(A)}還在進行中，切走後倒數照樣進行` : undefined,
                    ok: `切到${courseLabel(c)}`,
                  });
                  if (ok) await sw(c);
                }}
              >
                <span class="tl-course-name">{courseLabel(c)}</span>
                {active ? <span class="tl-tag">目前場次</span> : <PhaseBadge phase={pc.phase} />}
              </button>
              <ol class="tl-steps">
                <li {...item(pc.phase !== 'pending', `${c}:open`)}>
                  <span class="tl-dot" />
                  開盤
                  {status(pc.phase !== 'pending', `${c}:open`)}
                </li>
                {order.map((g, i) => {
                  const on = active && live?.group === g;
                  const at = pc.presented[g];
                  const idx = ov.courses[c].groups.indexOf(g);
                  return (
                    <li key={g} {...item(!!at && !on, `${c}:g:${g}`, on)}>
                      <button
                        type="button"
                        class="tl-group"
                        disabled={busy || !active || pc.phase === 'closed'}
                        title="換這組上台／重新計時"
                        onClick={async () => {
                          const ok = await ask({
                            title: at ? `${short(g)}重新計時？` : `改成${short(g)}上台？`,
                            body: live?.stage && live.group !== g ? `${short(live.group)}還在${live.stage.label}，會立刻結束` : STAGES_TEXT,
                            ok: at ? '重新計時' : `${short(g)}上台`,
                          });
                          if (ok) await present(g);
                        }}
                      >
                        <span class="tl-dot" />
                        <span class="tl-num">{pad2(i + 1)}</span>
                        <span class="swatch" style={{ background: seriesColor(Math.max(0, idx)) }} aria-hidden="true" />
                        <span class="tl-name">{short(g)}</span>
                        {status(!!at && !on, `${c}:g:${g}`, on)}
                        <span class="tl-meta">{on ? (live?.stage ? `${live.stage.label} ${countdown(live.leftMs)}` : '講評結束') : at ? clockTime(at) : ''}</span>
                      </button>
                    </li>
                  );
                })}
                <li {...item(pc.phase === 'closed', `${c}:dark`, pc.phase === 'dark')}>
                  <span class="tl-dot" />
                  暗盤
                  {status(pc.phase === 'closed', `${c}:dark`, pc.phase === 'dark')}
                  {pc.phase === 'dark' && pc.darkEndsAt && <span class="tl-meta">{countdown(pc.darkEndsAt - now)}</span>}
                </li>
                <li {...item(pc.phase === 'closed', `${c}:close`)}>
                  <span class="tl-dot" />
                  封盤
                  {status(pc.phase === 'closed', `${c}:close`)}
                </li>
              </ol>
            </li>
          );
        })}
        {courses.length > 0 && (
          <li class="tl-course">
            <div class="tl-head tl-head-static">
              <span class="tl-course-name">頒獎與總結</span>
            </div>
            <ol class="tl-steps">
              <li {...item(allAngel, 'angel')}>
                <span class="tl-dot" />
                確認天使投資獎
                {status(allAngel, 'angel')}
              </li>
              <li {...item(allRevealed && st.mode !== 'awards', 'awards', st.mode === 'awards')}>
                <span class="tl-dot" />
                頒獎典禮
                {status(allRevealed && st.mode !== 'awards', 'awards', st.mode === 'awards')}
                {st.mode === 'awards' && (
                  <span class="tl-meta">
                    {st.step + 1}/{st.total}
                  </span>
                )}
              </li>
              <li {...item(sumDone, 'summary', st.mode === 'summary' && !sumDone)}>
                <span class="tl-dot" />
                業師總結
                {status(sumDone, 'summary', st.mode === 'summary' && !sumDone)}
                {st.mode === 'summary' && (
                  <span class="tl-meta">
                    {st.step + 1}/{st.total}
                  </span>
                )}
              </li>
              <li {...item(false, 'end', st.mode === 'end')}>
                <span class="tl-dot" />
                散場
                {status(false, 'end', st.mode === 'end')}
              </li>
            </ol>
          </li>
        )}
      </ol>
      {pub.courses[A].phase !== 'closed' && <p class="tl-foot">點組別可以換組或重新計時</p>}
    </aside>
  );
}
