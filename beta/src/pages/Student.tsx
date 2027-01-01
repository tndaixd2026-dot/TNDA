// 投資：像買賣股票一樣把 100 萬分配給各組（學生不能投自己組）。登入、頁首、分頁在 Home.tsx。
// 由上往下：現在的狀況（台上那組直接在這裡投）→ 餘額 → 其他組 → 倍率怎麼算。
// 只看手機（遠端看直播）也要知道現在在做什麼、下一件事是什麼。
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { BUDGET, multiplierForRank, PRESENT_WINDOW_MS } from '../../shared/rules.ts';
import { countdown, parseWanInput, wan, yuanText } from '../../shared/format.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import { longCountdown, slotOf, taipeiDateTime, taipeiTime, type EventInfo } from '../../shared/score.ts';
import {
  COURSE_IDS,
  COURSE_SHORT,
  courseLabel,
  type Allocation,
  type CourseId,
  type MeState,
  type MyCourse,
  type PublicCourse,
  type PublicGroup,
  type PublicState,
} from '../../shared/types.ts';
import { ApiError, rpc, storageGet, storageSet, type Live } from '../api.ts';
import { GroupName, groupIndexMap, pad2, useToast } from '../ui/common.tsx';
import { OPEN_MS, reducedMotion } from '../ui/motion.ts';
import { PayoutTable } from '../ui/Payout.tsx';
import { PeerIcon } from '../ui/peer/icons.tsx';
import { nextGroup, presentingNow, StageClock, weightNow, type PresentingNow } from '../ui/Presenting.tsx';
import { Sparkle, Wan } from '../ui/y2k.tsx';

const STEP_KEY = 'lab.step';
const STEPS = [10_000, 50_000, 100_000];

/** 送出中的投資：登出時（Home.tsx）先等它送完，登入才作廢 */
let sending: Promise<void> = Promise.resolve();
export function investIdle(): Promise<void> {
  return sending;
}

/** 投資（學生、業師、來賓共用） */
export function Market({ token, live, now, onLogout }: { token: string; live: Live; now: number; onLogout: (msg?: string) => void }) {
  const { pub, me, setMe } = live;
  const toast = useToast();
  const [step, setStepState] = useState(() => {
    const saved = Number(storageGet(STEP_KEY));
    return STEPS.includes(saved) ? saved : 100_000;
  });
  // 送出中、還沒收到回應的金額（依場次分開：兩場的組名可能一樣）
  const [overlay, setOverlay] = useState<{ course: CourseId | null; alloc: Allocation }>({ course: null, alloc: {} });
  const [editing, setEditing] = useState<string | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const inflight = useRef(0);
  const failed = useRef(false);
  const lastGood = useRef<MeState | null>(null);

  // 已經揭曉、自己的報酬也拿到了的場次（剛頒完的那一場在上面）
  const onScreen = useLateReveal(pub, 'revealed');
  const godOn = useLateReveal(pub, 'godRevealed');
  const shown = pub && me ? COURSE_IDS.filter((c) => me.courses[c] && !me.courses[c]!.awaiting && pub.courses[c].revealed && onScreen(c)).reverse() : [];
  useRevealScroll(pub && me ? shown : null);

  function setStep(s: number) {
    setStepState(s);
    storageSet(STEP_KEY, String(s));
  }

  if (!pub || !me) {
    return (
      <main class="student">
        <h1 class="app-sr">投資</h1>
        <div class="loading">連線中…</div>
      </main>
    );
  }

  function submit(course: CourseId, group: string, amount: number) {
    setOverlay((o) => ({ course, alloc: { ...(o.course === course ? o.alloc : {}), [group]: amount } }));
    inflight.current++;
    chain.current = chain.current.then(async () => {
      try {
        lastGood.current = await rpc<MeState>('lab_invest', { token, course, grp: group, amount });
      } catch (err) {
        failed.current = true;
        // 密碼被重設、帳號被刪：直接回登入頁，不要讓之後每一下都失敗
        if (err instanceof ApiError && (err.code === 'bad_session' || err.code === 'not_in_roster')) {
          onLogout(err.message);
          return;
        }
        toast.show((err as Error).message, 'error');
      } finally {
        inflight.current--;
      }
      if (inflight.current > 0) return;
      if (failed.current) {
        failed.current = false;
        lastGood.current = null;
        let fresh: MeState | null = null;
        try {
          fresh = await rpc<MeState>('lab_me', { token });
        } catch {
          // 定時查詢會補上最新狀態
        }
        // 等待期間又按了別的：交給那一筆收尾，不要把它送出中的金額清掉
        if (inflight.current > 0) return;
        if (fresh) setMe(fresh);
      } else if (lastGood.current) {
        setMe(lastGood.current);
        lastGood.current = null;
      }
      setOverlay({ course: null, alloc: {} });
    });
    sending = chain.current;
  }

  const m = momentOf(pub, now);
  const course = pub.active;
  const pc = pub.courses[course];
  const mine = me.courses[course];
  const student = me.role === 'student';
  const trading = !!mine && m.kind === 'on';
  // 封盤了、還沒揭曉：只列自己投了什麼
  const waiting = trading ? [] : COURSE_IDS.filter((c) => me.courses[c] && pub.courses[c].phase === 'closed' && !shown.includes(c));
  const allShown = COURSE_IDS.every((c) => !me.courses[c] || shown.includes(c));
  const results = shown.map((c) => <MyResult key={c} pc={pub.courses[c]} mine={me.courses[c]!} name={me.name} student={student} both={COURSE_IDS.every((x) => me.courses[x])} ranked={godOn(c)} />);

  return (
    <main class="student">
      <h1 class="app-sr">投資</h1>
      {/* 換組、換時段、暗盤、休息時唸一次；倒數不唸 */}
      <p class="app-sr" role="status">
        {m.kind !== 'wait' || !allShown ? sayMoment(m, pub, now, trading) : null}
      </p>
      <p class="app-sr" role="status">
        {shown.map((c) => sayResult(c, me.courses[c]!)).join('，') || null}
      </p>

      {!trading && results}
      {m.kind === 'on' ? (
        <>
          {pc.phase === 'dark' && <DarkCard left={darkLeft(pc, now)} trading={trading} />}
          {trading ? (
            <Trading
              key={course}
              pub={pub}
              pc={pc}
              mine={mine}
              live={m.live}
              next={m.next}
              student={student}
              overlay={overlay.course === course ? overlay.alloc : {}}
              now={now}
              step={step}
              setStep={setStep}
              editing={editing}
              setEditing={setEditing}
              submit={(group, amount) => submit(course, group, amount)}
              notify={toast.show}
            />
          ) : (
            <>
              <StageCard pc={pc} live={m.live} next={m.next} title={`${COURSE_SHORT[course]} 現在台上`}>
                {m.live && <OnStageGroup pc={pc} group={m.live.group} />}
              </StageCard>
              <MyTurn pub={pub} me={me} now={now} />
            </>
          )}
        </>
      ) : (
        <>
          {m.kind === 'before' && (
            <MomentCard title="還沒開盤">
              <StartLine course={m.course} at={m.at} now={now} />
            </MomentCard>
          )}
          {m.kind === 'break' && (
            <MomentCard title="中場休息">
              <StartLine course={m.next} at={m.at} now={now} />
              {!pub.courses[m.closed].revealed && <p>{courseLabel(m.closed)}的結果，頒獎時公布</p>}
            </MomentCard>
          )}
          {m.kind === 'wait' && !allShown && (
            <MomentCard title="等待頒獎揭曉">
              <p>{pub.stage.mode === 'awards' ? '正在頒獎，結果會自動出現在這裡' : '頒獎時，結果會自動出現在這裡'}</p>
            </MomentCard>
          )}
          {m.kind !== 'wait' && <Upcoming pub={pub} me={me} now={now} course={m.kind === 'before' ? m.course : m.next} />}
        </>
      )}
      {waiting.map((c) => (
        <Holdings key={c} pc={pub.courses[c]} mine={me.courses[c]!} />
      ))}
      {trading && results}
      {toast.node}
    </main>
  );
}

// ---------- 現在的狀況 ----------

type Moment =
  /** 開盤中（含暗盤）。live：台上那組；next：下一組 */
  | { kind: 'on'; live: PresentingNow | null; next: string | null }
  | { kind: 'before'; course: CourseId; at: number | null }
  /** 一場封盤了、另一場還沒開盤 */
  | { kind: 'break'; closed: CourseId; next: CourseId; at: number | null }
  /** 都封盤了，等頒獎 */
  | { kind: 'wait' };

function momentOf(pub: PublicState, now: number): Moment {
  const pc = pub.courses[pub.active];
  if (pc.phase === 'open' || pc.phase === 'dark') {
    return { kind: 'on', live: presentingNow(pc, now), next: nextGroup(pc, orderOf(pub, pc)) };
  }
  const closed = COURSE_IDS.find((c) => pub.courses[c].phase === 'closed');
  const pending = COURSE_IDS.find((c) => pub.courses[c].phase === 'pending');
  if (!pending || (closed && pub.stage.mode === 'awards')) return { kind: 'wait' };
  if (closed) return { kind: 'break', closed, next: pending, at: pub.event.startAt[pending] };
  return { kind: 'before', course: pub.active, at: pub.event.startAt[pub.active] };
}

function darkLeft(pc: PublicCourse, now: number): number {
  return pc.darkEndsAt ? pc.darkEndsAt - now : 0;
}

/** 上台順序（中途改過名單時，順序裡沒有的組排在最後） */
function orderOf(pub: PublicState, pc: PublicCourse): string[] {
  const ids = pc.groups.map((g) => g.id);
  const order = pub.event.orders[pc.course].filter((g) => ids.includes(g));
  return [...order, ...ids.filter((g) => !order.includes(g))];
}

function sayMoment(m: Moment, pub: PublicState, now: number, trading: boolean): string {
  if (m.kind === 'before') return '還沒開盤';
  if (m.kind === 'break') return '中場休息';
  if (m.kind === 'wait') return '等待頒獎揭曉';
  const pc = pub.courses[pub.active];
  const dark = pc.phase === 'dark' ? (darkLeft(pc, now) > 0 ? (trading ? '暗盤，還能改投資' : '暗盤') : '封盤了') : '';
  let stage = '';
  if (m.live) {
    const { stage: st, weight, group } = m.live;
    stage = `${splitGroupLabel(group).short}在台上，${st ? `${st.label}，現在投乘以 ${weight}` : '講評結束'}`;
  } else if (!dark) stage = m.next ? `下一組 ${splitGroupLabel(m.next).short}` : '全部講完了，等封盤';
  return [dark, stage].filter(Boolean).join('，');
}

function sayResult(c: CourseId, mine: MyCourse): string {
  return `${COURSE_SHORT[c]}結果出來了${mine.result ? `，你的報酬 ${wan2(mine.result.payout)} 萬` : ''}`;
}

/** 大螢幕要先打開信封（OPEN_MS）才看得到得獎組：正在看手機的人晚一點才出結果，不要搶先 */
const REVEAL_LAG_MS = OPEN_MS + 1000;

/** 大螢幕已經公布了嗎（revealed 一飛沖天獎、godRevealed 股神獎）。一打開就揭曉過的不用等；畫面每秒會重畫，時間到就出現 */
function useLateReveal(pub: PublicState | null, what: 'revealed' | 'godRevealed'): (c: CourseId) => boolean {
  const seen = useRef<Partial<Record<CourseId, number>> | null>(null);
  if (pub) {
    const first = seen.current === null;
    const at = (seen.current ??= {});
    for (const c of COURSE_IDS) {
      if (!pub.courses[c][what]) delete at[c];
      else at[c] ??= first ? 0 : Date.now();
    }
  }
  return (c) => !!pub?.courses[c][what] && Date.now() - (seen.current?.[c] ?? 0) >= REVEAL_LAG_MS;
}

/** 揭曉的那一刻：直接捲到剛出來的報酬 */
function useRevealScroll(shown: CourseId[] | null) {
  const prev = useRef<CourseId[] | null>(null);
  const sig = shown?.join();
  useEffect(() => {
    if (!shown) return;
    const before = prev.current;
    prev.current = shown;
    const fresh = before && shown.find((c) => !before.includes(c));
    if (fresh) document.getElementById(`result-${fresh}`)?.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
  }, [sig]);
}

/** 沒有人在台上的時段：一張黑底大字卡 */
function MomentCard({ title, children }: { title: string; children: ComponentChildren }) {
  return (
    <section class="mk-now awaiting-card">
      <h2 class="mk-big awaiting-text">{title}</h2>
      {children}
    </section>
  );
}

/** 「15:00 跨域（週四）開始，還有 12:03」 */
function StartLine({ course, at, now }: { course: CourseId; at: number | null; now: number }) {
  if (at === null) return <p class="mk-when">等一下是{courseLabel(course)}</p>;
  if (now >= at) return <p class="mk-when">{courseLabel(course)}馬上開始</p>;
  return (
    <>
      <p class="mk-when">
        <strong>{whenText(at, now)}</strong> {courseLabel(course)}開始
      </p>
      <p>
        還有 <span class="mk-left">{longCountdown(at - now)}</span>
      </p>
    </>
  );
}

/** 今天只寫時間，其他天加上日期 */
function whenText(at: number, now: number): string {
  const full = taipeiDateTime(at);
  return full.split(' ')[0] === taipeiDateTime(now).split(' ')[0] ? taipeiTime(at) : full;
}

function DarkCard({ left, trading }: { left: number; trading: boolean }) {
  return (
    <section class="mk-now mk-dark" aria-label="暗盤">
      <p class="mk-kicker">暗盤</p>
      <p class="mk-big">
        <strong>{left > 0 ? '最後' : '時間到，封盤了'}</strong>
        {left > 0 && <span class="mk-clock">{countdown(left)}</span>}
      </p>
      {left > 0 && <p>各組金額先藏起來{trading && '，時間到之前還能改投資'}</p>}
    </section>
  );
}

/** 現在台上：上半是時段和倒數，下半（children）是那一組。沒有人在台上時寫下一組是誰 */
function StageCard({ pc, live, next, title, children }: { pc: PublicCourse; live: PresentingNow | null; next: string | null; title: string; children?: ComponentChildren }) {
  if (live) {
    return (
      <section class="mk-stage" aria-label="現在台上">
        <div class="mk-now">
          <p class="mk-kicker">
            <span>{title}</span>
            {next && <span>下一組 {splitGroupLabel(next).short}</span>}
          </p>
          <StageClock p={live} />
        </div>
        {children}
      </section>
    );
  }
  // 暗盤時上面已經有一張卡：不用再說在等什麼
  if (pc.phase === 'dark') return null;
  const first = Object.keys(pc.presented).length === 0;
  const name = next ? splitGroupLabel(next) : null;
  return (
    <section class="mk-now" aria-label="現在的狀況">
      <p class="mk-big">
        <strong>{!name ? '全部講完了' : first ? '等第一組上台' : '換組中'}</strong>
      </p>
      <p class="mk-when">
        {name ? (
          <>
            {!first && '下一組 '}
            <strong>{name.short}</strong> {name.nick}
          </>
        ) : (
          '等助教封盤，現在還能改投資'
        )}
      </p>
    </section>
  );
}

/** 台上那組（只能看：現在不是自己的場次） */
function OnStageGroup({ pc, group }: { pc: PublicCourse; group: string }) {
  const g = pc.groups.find((x) => x.id === group);
  return (
    <div class="stock stock-live">
      <div class="stock-head">
        <GroupName id={group} index={groupIndexMap(pc).get(group) ?? 0} />
        {g && <Quote pc={pc} g={g} />}
      </div>
    </div>
  );
}

/** 現在不是自己的場次：說自己什麼時候輪到 */
function MyTurn({ pub, me, now }: { pub: PublicState; me: MeState; now: number }) {
  const c = COURSE_IDS.find((x) => me.courses[x] && pub.courses[x].phase === 'pending');
  if (!c) return null;
  const at = pub.event.startAt[c];
  return (
    <div class="mk-turn">
      <p>
        你的場次 <strong>{courseLabel(c)}</strong> {at !== null && now < at && `${whenText(at, now)} 開始`}
      </p>
      <p>開盤時會自動切過去</p>
    </div>
  );
}

// ---------- 開盤中 ----------

interface TradingProps {
  pub: PublicState;
  pc: PublicCourse;
  mine: MyCourse;
  live: PresentingNow | null;
  next: string | null;
  student: boolean;
  overlay: Allocation;
  now: number;
  step: number;
  setStep: (s: number) => void;
  editing: string | null;
  setEditing: (g: string | null) => void;
  submit: (group: string, amount: number) => void;
  notify: (text: string, tone?: 'info' | 'error') => void;
}

function Trading(p: TradingProps) {
  const { pub, pc, mine, live, now } = p;
  const alloc: Allocation = { ...mine.alloc, ...p.overlay };
  const invested = Object.values(alloc).reduce((a, b) => a + b, 0);
  const remaining = BUDGET - invested;
  const canTrade = pc.phase === 'open' || darkLeft(pc, now) > 0;
  const say = useInvestSay(alloc, remaining);

  function change(group: string, delta: number) {
    const cur = alloc[group] ?? 0;
    if (delta > 0) {
      // 規格：餘額不足時擋下並提示（伺服器也會再驗證一次）
      if (delta > remaining) {
        p.notify(remaining > 0 ? `餘額不足，只剩 ${wan(remaining)} 萬` : '餘額不足', 'error');
        return;
      }
    } else {
      delta = Math.max(delta, -cur);
      if (delta === 0) return;
    }
    p.submit(group, cur + delta);
  }

  /** 直接輸入金額：成功回傳 null，失敗回傳說明（顯示在輸入框下方，手機鍵盤打開時也看得到） */
  function setExact(group: string, amount: number): string | null {
    const cur = alloc[group] ?? 0;
    if (amount - cur > remaining) return `最多可投 ${wan(cur + remaining)} 萬`;
    if (amount !== cur) p.submit(group, amount);
    return null;
  }

  const idx = groupIndexMap(pc);
  const byId = new Map(pc.groups.map((g) => [g.id, g]));
  const onStage = live ? byId.get(live.group) : undefined;
  const others = orderOf(pub, pc).filter((id) => id !== onStage?.id);
  const row = (g: PublicGroup) => {
    const cur = alloc[g.id] ?? 0;
    return (
      <Stock
        key={g.id}
        pc={pc}
        g={g}
        index={idx.get(g.id) ?? 0}
        own={g.id === mine.group}
        live={g === onStage}
        next={g.id === p.next}
        boost={weightNow(live, g.id)}
        cur={cur}
        // 加權後金額是伺服器算好的；送出中還沒回來時先不顯示
        weighted={(mine.alloc[g.id] ?? 0) === cur ? (mine.weighted?.[g.id] ?? cur) : cur}
        max={cur + remaining}
        step={p.step}
        canTrade={canTrade}
        editing={p.editing === g.id}
        setEditing={(on) => p.setEditing(on ? g.id : null)}
        change={(d) => change(g.id, d)}
        setExact={(n) => setExact(g.id, n)}
      />
    );
  };

  return (
    <>
      <StageCard pc={pc} live={live} next={p.next} title="現在台上">
        {onStage ? row(onStage) : live && <OnStageGroup pc={pc} group={live.group} />}
      </StageCard>

      <Wallet remaining={remaining} invested={invested}>
        {canTrade && remaining === 0 && <p>都投完了，封盤前還能改</p>}
        {canTrade && remaining > 0 && pc.phase === 'open' && <p>{closeText(pub, pc, live, now)}</p>}
        {canTrade && remaining > 0 && mine.group && <p>沒投完的錢，會從你們組扣</p>}
        {canTrade && !p.student && <p>投給你看好的組，會算進各組金額</p>}
      </Wallet>
      <p class="app-sr" role="status">
        {say || null}
      </p>

      {canTrade && (
        <div class="stepper" role="group" aria-label="每按一次的金額">
          <span>每按一次</span>
          {STEPS.map((s) => (
            <button key={s} type="button" class={`seg${p.step === s ? ' seg-on' : ''}`} aria-pressed={p.step === s} onClick={() => p.setStep(s)}>
              {wan(s)} 萬
            </button>
          ))}
        </div>
      )}

      <h2 class="mk-title">{onStage ? '其他組' : '各組'}</h2>
      <ul class="stocks">{others.map((id) => row(byId.get(id)!))}</ul>
      <HowPaid current={live?.stage?.key ?? 'other'} />
    </>
  );
}

/** 「最後一組講評完，再 5 分鐘暗盤就封盤，約 14:50」：照原定時間加上暗盤；進度落後就往後估（5 分鐘為單位） */
function closeText(pub: PublicState, pc: PublicCourse, live: PresentingNow | null, now: number): string {
  const ev: EventInfo = pub.event;
  const planned = pc.course === 'wed' ? ev.breakAt : ev.endAt;
  const text = `最後一組講評完，再 ${Math.max(1, Math.round(pub.darkMs / 60_000))} 分鐘暗盤就封盤`;
  if (planned === null) return text;
  const left = orderOf(pub, pc).filter((g) => !pc.presented[g] && g !== live?.group).length;
  const need = left * ev.slotMin * 60_000 + (live ? Math.max(0, PRESENT_WINDOW_MS - live.elapsedMs) : 0);
  const step = 5 * 60_000;
  return `${text}，約 ${taipeiTime(Math.ceil(Math.max(planned, now + need) / step) * step + pub.darkMs)}`;
}

/** 按完停手 0.5 秒才唸一次「第3組 25 萬，還剩 30 萬」，連按時不會一直唸 */
function useInvestSay(alloc: Allocation, remaining: number): string {
  const [say, setSay] = useState('');
  const prev = useRef(alloc);
  const sig = JSON.stringify(alloc);
  useEffect(() => {
    const timer = setTimeout(() => {
      const before = prev.current;
      prev.current = alloc;
      const changed = Object.keys({ ...before, ...alloc }).filter((g) => (before[g] ?? 0) !== (alloc[g] ?? 0));
      if (changed.length) setSay(`${changed.map((g) => `${splitGroupLabel(g).short} ${wan(alloc[g] ?? 0)} 萬`).join('，')}，還剩 ${wan(remaining)} 萬`);
    }, 500);
    return () => clearTimeout(timer);
  }, [sig]);
  return say;
}

function Wallet({ remaining, invested, children }: { remaining: number; invested: number; children: ComponentChildren }) {
  return (
    <section class="wallet" aria-label="餘額">
      <div class="wallet-row">
        <span>可用餘額</span>
        <span class="wallet-value">
          <Wan value={remaining} ms={450} step={10_000} />
          <small> 萬</small>
        </span>
        <span class="wallet-in">已投 {wan(invested)} 萬</span>
      </div>
      {children}
    </section>
  );
}

/** 某組現在的金額和名次（暗盤時藏起來） */
function Quote({ pc, g }: { pc: PublicCourse; g: PublicGroup }) {
  if (pc.phase === 'dark' || g.total === null) return <span class="quote-muted">金額隱藏</span>;
  return (
    <span class="stock-quote">
      <span class="quote-total">
        <span key={g.total} class="bump">
          {wan(g.total)}
        </span>
        <small>萬</small>
      </span>
      {/* 還沒有人投的時候大家都是第 1 名：不寫名次 */}
      {g.total > 0 && g.rank !== null && (
        <span class="quote-rank">
          第 {g.rank} 名 ×{multiplierForRank(g.rank)}
        </span>
      )}
    </span>
  );
}

interface StockProps {
  pc: PublicCourse;
  g: PublicGroup;
  index: number;
  own: boolean;
  /** 正在台上 */
  live: boolean;
  next: boolean;
  boost: number;
  /** 我投的金額、加權後的金額、最多可以投到多少 */
  cur: number;
  weighted: number;
  max: number;
  step: number;
  canTrade: boolean;
  editing: boolean;
  setEditing: (on: boolean) => void;
  change: (delta: number) => void;
  setExact: (amount: number) => string | null;
}

function Stock(p: StockProps) {
  const { g, cur, step, canTrade, live } = p;
  const short = splitGroupLabel(g.id).short;
  const amount = useRef<HTMLButtonElement>(null);
  function closeEditor() {
    p.setEditing(false);
    amount.current?.focus({ preventScroll: true });
  }
  const body = (
    <>
      <div class="stock-head">
        <GroupName id={g.id} index={p.index} />
        <Quote pc={p.pc} g={g} />
      </div>
      {live && !p.own && (
        <p class="stock-boost-tag">
          現在投 <strong>×{p.boost}</strong>
        </p>
      )}
      {p.next && !live && <p class="stock-next">下一組</p>}
      {p.own ? (
        <p class="stock-own-note">{live ? '你的組在台上，自己不能投' : '自己的組'}</p>
      ) : (
        <div class="stock-trade">
          <button type="button" class="btn-round" disabled={!canTrade || cur === 0} onClick={() => p.change(-step)} aria-label={`${short} 減少 ${wan(step)} 萬`}>
            <Sign />
          </button>
          <button
            ref={amount}
            type="button"
            class={`hold-amount${cur > 0 ? ' hold-on' : ''}${wan(cur).length > 4 ? ' hold-long' : ''}`}
            disabled={!canTrade}
            aria-expanded={p.editing}
            onClick={() => p.setEditing(!p.editing)}
            aria-label={`我投 ${wan(cur)} 萬，${short}，直接輸入金額`}
          >
            <span class="hold-label">我投</span>
            <span key={cur} class="bump">
              {wan(cur)}
              <small> 萬</small>
            </span>
          </button>
          <button type="button" class="btn-round btn-plus" disabled={!canTrade} onClick={() => p.change(step)} aria-label={`${short} 增加 ${wan(step)} 萬`}>
            <Sign plus />
          </button>
        </div>
      )}
      {!p.own && cur > 0 && p.weighted !== cur && <p class="stock-weighted">加權後 {wan(p.weighted)} 萬</p>}
      {!p.own && canTrade && p.editing && (
        <AmountEditor
          initial={cur}
          max={p.max}
          onCancel={closeEditor}
          onSave={(n) => {
            const err = p.setExact(n);
            if (!err) closeEditor();
            return err;
          }}
        />
      )}
    </>
  );
  return live ? <div class="stock stock-live">{body}</div> : <li class={`stock${p.own ? ' stock-own' : ''}`}>{body}</li>;
}

function Sign({ plus }: { plus?: boolean }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" aria-hidden="true">
      <path d={plus ? 'M4 12 H20 M12 4 V20' : 'M4 12 H20'} />
    </svg>
  );
}

function AmountEditor(p: { initial: number; max: number; onSave: (amount: number) => string | null; onCancel: () => void }) {
  const [value, setValue] = useState(wan(p.initial));
  const [error, setError] = useState<string | null>(null);
  const errRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) errRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  const input = useRef<HTMLInputElement>(null);
  const parsed = parseWanInput(value);
  // 打開就能直接打：游標在輸入框，原本的數字全選
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  function save(e: Event) {
    e.preventDefault();
    if (parsed === null) {
      setError('請輸入金額（萬）');
      return;
    }
    setError(p.onSave(parsed));
  }
  return (
    <form
      class="amount-editor"
      onSubmit={save}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        p.onCancel();
      }}
    >
      <div class="amount-editor-row">
        <input
          ref={input}
          class="text-input"
          type="text"
          inputMode="decimal"
          autocomplete="off"
          value={value}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          aria-label="金額（萬）"
        />
        <span class="unit">萬</span>
        <button class="btn btn-primary" type="submit">
          確定
        </button>
        <button class="btn" type="button" onClick={p.onCancel}>
          取消
        </button>
      </div>
      {/* 緊接在輸入框下面：手機鍵盤打開時才看得到 */}
      {error && (
        <p class="form-error" role="alert" ref={errRef}>
          {error}
        </p>
      )}
      <div class="amount-quick">
        {[0, 10, 20, 30, 40, 50].map((w) => (
          <button key={w} type="button" class="chip" disabled={w * 10_000 > p.max} onClick={() => setValue(String(w))}>
            {w}
          </button>
        ))}
        <button type="button" class="chip" onClick={() => setValue(wan(p.max))}>
          最多 {wan(p.max)}
        </button>
      </div>
      <p class="amount-preview">{parsed !== null ? `= ${yuanText(parsed)}` : '單位：萬'}</p>
    </form>
  );
}

/** 倍率說明：開盤中收起來，現在的時段會標出來；還沒開盤時打開 */
function HowPaid({ current, open }: { current: Parameters<typeof PayoutTable>[0]['current']; open?: boolean }) {
  return (
    <details class="mk-how" open={open}>
      <summary>
        倍率怎麼算
        <PeerIcon name="down" size={20} />
      </summary>
      <PayoutTable current={current} />
    </details>
  );
}

// ---------- 還沒開盤 ----------

/** 下一場：餘額、上台順序和大約時間 */
function Upcoming({ pub, me, now, course }: { pub: PublicState; me: MeState; now: number; course: CourseId }) {
  const mine = me.courses[course];
  if (!mine) return <MyTurn pub={pub} me={me} now={now} />;
  const pc = pub.courses[course];
  const idx = groupIndexMap(pc);
  return (
    <>
      <Wallet remaining={BUDGET} invested={0}>
        <p>開盤後就能投</p>
      </Wallet>
      <h2 class="mk-title">上台順序</h2>
      <ol class="stocks stocks-next">
        {orderOf(pub, pc).map((id, i) => {
          const slot = slotOf(pub.event, course, id);
          return (
            <li key={id} class={`stock${id === mine.group ? ' stock-own' : ''}`}>
              <span class="mk-no">{i + 1}</span>
              <span class="mk-who">
                <GroupName id={id} index={idx.get(id) ?? 0} />
                {id === mine.group && <span class="stock-own-note">自己的組</span>}
              </span>
              {slot && <span class="mk-slot">約 {taipeiTime(slot.from)}</span>}
            </li>
          );
        })}
      </ol>
      <HowPaid current={null} open />
    </>
  );
}

// ---------- 封盤後 ----------

/** 封盤了、還沒揭曉：自己投了哪些 */
function Holdings({ pc, mine }: { pc: PublicCourse; mine: MyCourse }) {
  const idx = groupIndexMap(pc);
  const list = pc.groups.filter((g) => (mine.alloc[g.id] ?? 0) > 0);
  return (
    <section class="card mk-list">
      <h2>{courseLabel(pc.course)}我投的</h2>
      {list.length === 0 && <p>沒有投資</p>}
      <ul>
        {list.map((g) => {
          const amount = mine.alloc[g.id];
          const weighted = mine.weighted?.[g.id] ?? amount;
          return (
            <li key={g.id}>
              <GroupName id={g.id} index={idx.get(g.id) ?? 0} />
              <span class="mk-amount">
                <strong>{wan2(amount)} 萬</strong>
                {weighted !== amount && <small>加權後 {wan2(weighted)} 萬</small>}
              </span>
            </li>
          );
        })}
      </ul>
      {mine.group && mine.remaining > 0 && <p>還有 {wan2(mine.remaining)} 萬沒投完，會從你們組扣</p>}
    </section>
  );
}

/** 結果頁的金額：四捨五入到小數 2 位（萬），窄手機也放得下 */
function wan2(amount: number): string {
  return wan(Math.round(amount / 100) * 100);
}

/** 我的報酬＋最終排名（我投的金額寫在每一組下面） */
/** ranked：大螢幕也拆開股神獎的信封了，才出個人名次 */
function MyResult({ pc, mine, name, student, both, ranked }: { pc: PublicCourse; mine: MyCourse; name: string; student: boolean; both: boolean; ranked: boolean }) {
  const results = pc.results;
  if (!results) return null;
  const idx = groupIndexMap(pc);
  const isGod = student && results.stockGods.some((g) => g.name === name);
  const payout = mine.result ? Math.round(mine.result.payout / 100) * 100 : 0;
  return (
    <>
      <section class="card result-card" id={`result-${pc.course}`}>
        <Sparkle class="result-spark" size={36} color="var(--tnda-orange)" />
        <h2>{both ? `${courseLabel(pc.course)}的報酬` : '你的報酬'}</h2>
        {mine.result ? (
          <>
            <p class={`result-value${wan(payout).length > 5 ? ' result-long' : ''}`}>
              <Wan value={payout} ms={1400} from={0} />
              <small> 萬</small>
            </p>
            {student && !ranked && <p>你的名次，等股神獎頒完公布</p>}
            {ranked && mine.result.rank !== null && (
              <p class="result-rank">
                第 {mine.result.rank} 名 / {mine.result.of} 人{isGod && <span class="award-tag">股神獎</span>}
              </p>
            )}
          </>
        ) : (
          <p>這場沒有投資</p>
        )}
        {(mine.deducted ?? 0) > 0 && <p>{wan2(mine.deducted ?? 0)} 萬沒投完，已從你們組扣</p>}
      </section>
      <section class="card mk-list mk-rank">
        <h2>{both ? `${courseLabel(pc.course)}的排名` : '最終排名'}</h2>
        <ol>
          {results.groups.map((g) => {
            const amount = mine.alloc[g.group] ?? 0;
            const weighted = mine.weighted?.[g.group] ?? amount;
            return (
              <li key={g.group}>
                <span class="mk-no">{pad2(g.rank)}</span>
                <span class="mk-who">
                  <GroupName id={g.group} index={idx.get(g.group) ?? 0} />
                  {(results.rocket.includes(g.group) || pc.angel?.includes(g.group)) && (
                    <span class="mk-tags">
                      {results.rocket.includes(g.group) && <span class="award-tag">一飛沖天</span>}
                      {pc.angel?.includes(g.group) && <span class="award-tag">天使投資</span>}
                    </span>
                  )}
                  {g.penalty > 0 && (
                    <span class="mk-cut">
                      組員沒投完，<span>扣 {wan2(g.penalty)} 萬</span>
                    </span>
                  )}
                </span>
                <span class="mk-amount">
                  <strong>{wan2(g.final)} 萬</strong>
                  <small>×{g.multiplier}</small>
                </span>
                {amount > 0 && (
                  <span class="mk-mine">
                    <span>
                      我投 {wan2(amount)} 萬{weighted !== amount && `，加權後 ${wan2(weighted)} 萬`}
                    </span>
                    <span>報酬 {wan2(weighted * g.multiplier)} 萬</span>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </section>
    </>
  );
}
