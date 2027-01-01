// 業師：評分＋投資。評分的資料與儲存在 use-judge.ts（每按一次就存，斷網會留著補送）。
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { countdown } from '../../shared/format.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import {
  CRITERIA,
  longCountdown,
  missingItems,
  nextMark,
  scoreText,
  slotOf,
  taipeiTime,
  weightedTotal,
  type EventInfo,
  type ScoreValues,
} from '../../shared/score.ts';
import { COURSE_IDS, COURSE_SHORT, courseLabel, type CourseId, type PublicState } from '../../shared/types.ts';
import { useJudge, useLost, type Judge } from '../use-judge.ts';
import type { PendingScore } from '../save-queue.ts';
import { Logo, useToast } from '../ui/common.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { Face } from '../ui/Face.tsx';
import { presentingNow, type PresentingNow } from '../ui/Presenting.tsx';
import { CriterionCard } from '../ui/score/CriterionCard.tsx';
import { GroupInfo, useJudgeGroup } from '../ui/score/GroupInfo.tsx';
import { GroupList, samePick, type Pick } from '../ui/score/GroupList.tsx';
import { Icon } from '../ui/score/icons.tsx';
import type { PageProps } from './Home.tsx';
import { Market } from './Student.tsx';

/** 手機橫拿：畫面很矮，換組後直接捲到評分的地方 */
const FLAT = '(min-width: 640px) and (max-height: 500px)';
/** 倒數剩這麼多就變醒目 */
const SOON_MS = 5 * 60_000;

const shortOf = (group: string) => splitGroupLabel(group).short;
/** 後面要接中文字時用：英文或數字結尾就空一格 */
const spaced = (text: string) => text.replace(/([A-Za-z0-9])$/, '$1 ');
const named = (group: string) => spaced(shortOf(group));
/** 兩堂都有「第2組」：不是現在這堂的就加上堂課名稱 */
const namedFrom = (p: Pick, cur: Pick) => (p.course === cur.course ? '' : spaced(COURSE_SHORT[p.course])) + named(p.group);
/** 動詞＋組名：「看第2組」「看 VSAI 第2組」 */
const verb = (v: string, name: string) => v + (/^[A-Za-z0-9]/.test(name) ? ' ' : '') + name;
const minSec = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`;
};

/** 頁首的倒數：離中場休息多久、休息到幾點、離最後一組結束多久。short 給手機用 */
function headMark(pub: PublicState, now: number, busy: boolean): { label: string; short: string; value: string | null; soon: boolean } | null {
  const ev = pub.event;
  const { wed, thu } = pub.courses;
  const back = ev.startAt.thu;
  if (wed.phase === 'closed' && thu.phase === 'closed') return { label: '兩場都結束了', short: '都結束了', value: null, soon: false };
  // 下半場有組上過台了＝休息結束。照實際進度走：提早結束就提早算休息，還有組在台上就不算
  const second = Object.keys(thu.presented).length > 0;
  const rest = wed.phase === 'closed' || (wed.phase !== 'dark' && ev.breakAt !== null && now >= ev.breakAt);
  if (rest && !busy && !second && back !== null && now < back) {
    return { label: '中場休息中', short: '休息中', value: `${taipeiTime(back)} 繼續`, soon: back - now <= SOON_MS };
  }
  const m = nextMark(second ? { ...ev, breakAt: null } : ev, now);
  if (!m) return null;
  return {
    label: m.label,
    short: { start: '離開始', break: '離休息', end: '離結束', over: m.label }[m.kind],
    value: m.kind === 'over' ? null : longCountdown(m.leftMs),
    soon: (m.kind === 'break' || m.kind === 'end') && m.leftMs <= SOON_MS,
  };
}

export function Mentor(props: PageProps) {
  const { token, live, now, onLogout } = props;
  const pub = live.pub!;
  const me = live.me!;
  const toast = useToast();
  const confirm = useConfirm();
  const [tab, setTab] = useState<'score' | 'invest'>('score');
  const [picked, setPicked] = useState<Pick | null>(null);
  // 伺服器不收的分數：留在畫面上，直到按掉
  const losses = useLost(me.name);

  const phaseKey = COURSE_IDS.map((c) => `${pub.courses[c].phase}:${pub.courses[c].closedAt ?? ''}`).join('|');
  const judge = useJudge({
    token,
    name: me.name,
    offset: live.offset,
    phaseKey,
    onError: (message, p, code) => {
      if (code === 'old_round') return toast.show('這是彩排時的分數，沒有存進正式評分', 'error');
      toast.show(`${named(p.group)}沒存到：${message}`, 'error');
      losses.add(p);
    },
    onSession: (message) => onLogout(message),
  });
  const latest = useRef(judge);
  latest.current = judge;
  // 正式評分開始了，彩排時沒存到的就不用管了
  const round = judge.state?.round;
  const lost = losses.lost.filter((p) => round === undefined || p.round === undefined || p.round === round);

  const event = pub.event;
  const stage: Record<CourseId, PresentingNow | null> = { wed: presentingNow(pub.courses.wed, now), thu: presentingNow(pub.courses.thu, now) };

  // 這堂能不能改分數。盤況用公開狀態判斷（比自己的資料更快知道封盤）；暗盤倒數到 0 就先鎖，不用等伺服器
  const canEdit = (c: CourseId): boolean => {
    const j = judge.state?.courses[c];
    if (!j?.judging) return false;
    if (j.reopened) return true;
    const pc = pub.courses[c];
    return pc.phase !== 'closed' && !(pc.phase === 'dark' && pc.darkEndsAt !== null && now >= pc.darkEndsAt);
  };
  const both = <T,>(f: (c: CourseId) => T): Record<CourseId, T> => ({ wed: f('wed'), thu: f('thu') });
  const judging = both((c) => judge.state?.courses[c].judging ?? false);
  const locked = both((c) => judging[c] && !canEdit(c));
  const reopened = both((c) => judging[c] && pub.courses[c].phase === 'closed' && judge.state!.courses[c].reopened);
  const missing = (c: CourseId, g: string) => missingItems(judge.scoreOf(c, g));
  const todo = (p: Pick) => canEdit(p.course) && missing(p.course, p.group) > 0;

  const all: Pick[] = COURSE_IDS.flatMap((course) => event.orders[course].map((group) => ({ course, group })));
  // 台上那組剛好被改名、刪掉時，等下一次更新
  const onStage: Pick | null = (() => {
    const up = (x: CourseId) => !!stage[x] && event.orders[x].includes(stage[x]!.group);
    const c = up(pub.active) ? pub.active : COURSE_IDS.find(up);
    return c ? { course: c, group: stage[c]!.group } : null;
  })();
  /** 上過台了沒（助教沒按上台時，照預定的時間算） */
  const wasUp = (p: Pick): boolean => {
    const pc = pub.courses[p.course];
    if (pc.phase === 'dark' || pc.phase === 'closed') return true;
    if (pc.phase === 'pending') return false;
    if (pc.presented[p.group]) return true;
    const slot = slotOf(event, p.course, p.group);
    return !onStage && slot !== null && now >= slot.from;
  };
  // 評完之後看哪一組：正在台上、還沒評完的 → 上過台、漏評的。台上那組剛評完就等下一組上台，不叫他回頭或先評還沒上台的
  const nextOf = (from: Pick): Pick | null => {
    if (onStage && !samePick(onStage, from) && todo(onStage)) return onStage;
    if (samePick(onStage, from) && pub.courses[from.course].phase === 'open') return null;
    const i = all.findIndex((p) => samePick(p, from));
    return [...all.slice(i + 1), ...all.slice(0, Math.max(0, i))].find((p) => todo(p) && wasUp(p)) ?? null;
  };

  // 助教開放補改的那堂：沒評完的組優先，都評完就從第一組
  const openAgain = COURSE_IDS.filter((c) => reopened[c] && event.orders[c].length > 0).map((course) => {
    const groups = all.filter((p) => p.course === course);
    return groups.find(todo) ?? groups[0];
  });
  // 第一次進來：正在台上的組 → 助教又開放的 → 第一個沒評完的 → 第一組。之後台上換組不會自動切走
  const valid = picked && event.orders[picked.course].includes(picked.group) ? picked : null;
  const first =
    judge.state && !valid
      ? ((onStage && judging[onStage.course] ? onStage : null) ??
        openAgain[0] ??
        all.find(todo) ??
        onStage ??
        all.find((p) => p.course === pub.active) ??
        all[0] ??
        null)
      : null;
  useEffect(() => {
    if (first) setPicked(first);
  }, [first?.course, first?.group]);
  const cur = valid ?? first;

  const info = useJudgeGroup(token, cur?.course ?? null, cur?.group ?? null, (m) => onLogout(m));

  const main = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const toTitle = useRef(false);
  /** 換組。focus：按的按鈕換組後會不見（或變成別組的），焦點移到新的組名，也會唸出來 */
  function go(p: Pick, focus = true) {
    toTitle.current = focus && !samePick(p, cur);
    setPicked(p);
    // 捲到很下面看資料時換組：回到這一組的最上面
    const el = main.current;
    if (el && (el.getBoundingClientRect().top < 0 || matchMedia(FLAT).matches)) el.scrollIntoView({ block: 'start' });
  }
  useLayoutEffect(() => {
    if (toTitle.current) title.current?.focus({ preventScroll: true });
    toTitle.current = false;
  }, [cur?.course, cur?.group]);

  async function logout() {
    // 打到一半的數字先收下來，再把還沒存的送完
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (latest.current.pending > 0 && (latest.current.status === 'offline' || !(await latest.current.flush()))) {
      const ok = await confirm.ask({
        title: `還有 ${latest.current.pending} 筆分數沒存到`,
        body: <p>先不要登出，連上網路就會自動送出。現在登出的話，要在這台裝置重新登入才會補送</p>,
        ok: '照樣登出',
        cancel: '先不要',
        tone: 'danger',
      });
      if (!ok) return;
    }
    // 伺服器上的這個登入由 Home 作廢（lab_logout）
    onLogout();
  }

  function show(t: 'score' | 'invest') {
    setTab(t);
    window.scrollTo(0, 0);
  }

  // 分數送不出去就是沒連上，不用等定時查詢也失敗
  const connected = live.connected && judge.status !== 'offline';
  // 開放補改的是另一堂：上面多一條「去改」
  const elsewhere = openAgain.filter((p) => p.course !== cur?.course);
  const mark = headMark(pub, now, onStage !== null);

  return (
    <div class={`mentor${tab === 'score' ? ' is-score' : ''}`}>
      <header class="mx-head">
        <span class="mx-head-logo">
          <Logo tone="white" size={30} wordmark={false} />
          <strong>這個殼以！</strong>
        </span>
        <nav class="mx-mode" aria-label="功能">
          <button type="button" aria-current={tab === 'score' ? 'page' : undefined} onClick={() => show('score')}>
            評分
          </button>
          <button type="button" aria-current={tab === 'invest' ? 'page' : undefined} onClick={() => show('invest')}>
            投資
          </button>
        </nav>
        {mark && (
          <div class={`mx-mark${mark.soon ? ' is-soon' : ''}`}>
            <Icon name="clock" size={22} />
            <span class="mx-long">{mark.label}</span>
            <span class="mx-short">{mark.short}</span>
            {mark.value && <strong>{mark.value}</strong>}
          </div>
        )}
        <div class={`mx-me${connected ? '' : ' is-off'}`}>
          <span class="mx-conn" role="status">
            <i aria-hidden="true" />
            <span class="mx-long">{connected ? '已連線' : '重新連線中'}</span>
            <span class="mx-short">{connected ? '已連線' : '離線'}</span>
          </span>
          <span class="mx-name">
            <Face src={props.face} />
            <span>{me.name}</span>
          </span>
          <button type="button" class="mx-logout" onClick={() => void logout()}>
            登出
          </button>
        </div>
      </header>

      {tab === 'invest' ? (
        <Market {...props} />
      ) : !judge.state || !cur ? (
        <p class="loading" role="status">
          {judge.state ? '還沒有組別' : '讀取分數中…'}
        </p>
      ) : (
        <div class="mx-body-grid">
          <button type="button" class="mx-skip" onClick={() => document.getElementById('score')?.focus()}>
            跳到評分
          </button>
          <GroupList
            event={event}
            cur={cur}
            live={both((c) => stage[c]?.group ?? null)}
            judging={judging}
            locked={locked}
            reopened={reopened}
            missing={missing}
            onPick={(p) => go(p, false)}
          />
          <main class={`mx-main${elsewhere.length > 0 || COURSE_IDS.some((c) => judging[c] && pub.courses[c].phase === 'dark') ? ' is-tight' : ''}`} ref={main}>
            {elsewhere.map((p) => (
              <section key={p.course} class="mx-again" role="status">
                <Icon name="unlock" size={24} />
                <p>
                  {verb('助教開放了', COURSE_SHORT[p.course])}，<span class="mx-nobr">可以改分數</span>
                </p>
                <button type="button" onClick={() => go(p)}>
                  去改
                  <Icon name="arrow" size={20} />
                </button>
              </section>
            ))}
            {COURSE_IDS.map((c) => (
              <DarkBar key={c} course={c} pub={pub} now={now} show={judging[c]} cur={cur} missing={missing} onPick={go} />
            ))}
            <GroupHead
              cur={cur}
              pub={pub}
              event={event}
              onStage={onStage}
              stage={onStage ? stage[onStage.course] : null}
              stageTodo={onStage !== null && (todo(onStage) || !judging[onStage.course])}
              wasUp={wasUp(cur)}
              title={title}
              onPick={go}
            />
            <div class="mx-work">
              <ScorePanel
                key={`${cur.course}|${cur.group}`}
                cur={cur}
                judge={judge}
                latest={latest}
                closed={pub.courses[cur.course].phase === 'closed'}
                editable={canEdit(cur.course)}
                next={nextOf(cur)}
                more={all.some((p) => !samePick(p, cur) && todo(p))}
                shut={all.filter((p) => !canEdit(p.course) && missing(p.course, p.group) > 0).length}
                undone={all.filter((p) => p.course === cur.course && missing(p.course, p.group) > 0).length}
                lost={lost}
                onSaved={losses.drop}
                onPick={go}
              />
              <GroupInfo data={info.data} failed={info.failed} />
            </div>
          </main>
        </div>
      )}
      {toast.node}
      {confirm.node}
    </div>
  );
}

/** 暗盤：幾分幾秒後鎖定分數，還有哪幾組沒評完 */
function DarkBar({ course, pub, now, show, cur, missing, onPick }: {
  course: CourseId;
  pub: PublicState;
  now: number;
  show: boolean;
  cur: Pick;
  missing: (c: CourseId, g: string) => number;
  onPick: (p: Pick) => void;
}) {
  const pc = pub.courses[course];
  if (!show || pc.phase !== 'dark' || pc.darkEndsAt === null) return null;
  const left = pc.darkEndsAt - now;
  const rest = pub.event.orders[course].filter((g) => missing(course, g) > 0);
  return (
    <section class="mx-dark" aria-label={`${courseLabel(course)}快要鎖定分數`}>
      <p class="mx-dark-time">
        <Icon name="lock" size={26} />
        {left > 0 ? (
          <>
            <strong>{minSec(left)}</strong>
            <span>後鎖定分數</span>
          </>
        ) : (
          <span>正在鎖定分數</span>
        )}
        <small>{COURSE_SHORT[course]}</small>
      </p>
      {rest.length === 0 ? (
        <p class="mx-dark-ok">
          <Icon name="check" size={20} stroke={3.5} />
          你都評完了
        </p>
      ) : (
        <div class="mx-dark-rest">
          <span>還有 {rest.length} 組沒評完</span>
          {rest.map((g) => (
            <button key={g} type="button" aria-current={samePick(cur, { course, group: g }) ? 'true' : undefined} onClick={() => onPick({ course, group: g })}>
              {shortOf(g)}
              <small>差 {missing(course, g)} 項</small>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

/** 台上換組時唸一次「第N組上台了」；自己換到別組看不會再唸 */
function useStageNews(onStage: Pick | null): string {
  const key = onStage ? `${onStage.course}|${onStage.group}` : '';
  const last = useRef(key);
  const [news, setNews] = useState('');
  useEffect(() => {
    if (last.current === key) return;
    last.current = key;
    setNews(onStage ? `${spaced(COURSE_SHORT[onStage.course])}${named(onStage.group)}上台了` : '');
  }, [key]);
  return news;
}

/** 組名、題目、組員、現在台上是哪一組 */
function GroupHead({ cur, pub, event, onStage, stage, stageTodo, wasUp, title, onPick }: {
  cur: Pick;
  pub: PublicState;
  event: EventInfo;
  onStage: Pick | null;
  stage: PresentingNow | null;
  /** 台上那組還沒評完（或不用評，但可以跟著看） */
  stageTodo: boolean;
  /** 現在看的這組上過台了 */
  wasUp: boolean;
  title: { current: HTMLHeadingElement | null };
  onPick: (p: Pick) => void;
}) {
  const g = pub.courses[cur.course].groups.find((x) => x.id === cur.group);
  const { short, nick } = splitGroupLabel(cur.group);
  const slot = slotOf(event, cur.course, cur.group);
  const here = samePick(cur, onStage);
  const news = useStageNews(onStage);
  const part = stage && (
    <span class="mx-stage-part">
      {stage.stage ? (
        <>
          {stage.stage.label} 剩 <b>{countdown(stage.leftMs)}</b>
        </>
      ) : (
        '講評時間到'
      )}
    </span>
  );
  return (
    <header class="mx-group">
      <div class="mx-group-name">
        <h1 ref={title} tabIndex={-1}>
          {nick && <span class="mx-no">{short}</span>}
          {nick || short}
        </h1>
        {g && (g.work || g.slogan) && (
          <p class="mx-about">
            {g.work && <strong>《{g.work}》</strong>}
            {g.slogan && <span class="mx-slogan">{g.slogan}</span>}
          </p>
        )}
        <p class="mx-group-meta">
          <span>
            {courseLabel(cur.course)}
            {slot && ` ${taipeiTime(slot.from)} 上台`}
          </span>
          {g && g.memberNames.length > 0 && <span>{g.memberNames.join('、')}</span>}
        </p>
      </div>
      {here ? (
        <div class="mx-stage is-here">
          <Icon name="mic" size={22} />
          <strong>正在台上</strong>
          {part}
        </div>
      ) : onStage && stageTodo ? (
        <button type="button" class="mx-stage is-other" onClick={() => onPick(onStage)}>
          <Icon name="mic" size={22} />
          <strong>
            {namedFrom(onStage, cur)}上台了，<span class="mx-nobr">切過去</span>
          </strong>
          {part}
          <Icon name="arrow" size={20} />
        </button>
      ) : !wasUp ? (
        <div class="mx-stage">
          <Icon name="clock" size={22} />
          <strong>這組還沒上台</strong>
          <span class="mx-stage-part">{onStage ? verb('台上是', namedFrom(onStage, cur)) : slot && `${taipeiTime(slot.from)} 開始`}</span>
        </div>
      ) : onStage ? (
        <button type="button" class="mx-stage" onClick={() => onPick(onStage)}>
          <Icon name="mic" size={22} />
          <strong>{namedFrom(onStage, cur)}還在台上</strong>
          {part}
        </button>
      ) : pub.courses[pub.active].phase === 'open' ? (
        <div class="mx-stage">
          <Icon name="mic" size={22} />
          <strong>現在沒有人在台上</strong>
        </div>
      ) : null}
      {/* 倒數每秒會變，不放進即時朗讀；只在換組時唸一次 */}
      <span class="mx-sr" role="status">
        {news}
      </span>
    </header>
  );
}

/** 等超過 ms 才算數：存檔通常不到 0.1 秒，避免「正在存」一直閃 */
function useAfter(on: boolean, ms: number): boolean {
  const [past, setPast] = useState(false);
  useEffect(() => {
    if (!on) return setPast(false);
    const id = setTimeout(() => setPast(true), ms);
    return () => clearTimeout(id);
  }, [on, ms]);
  return on && past;
}

function ScorePanel({ cur, judge, latest, closed, editable, next, more, shut, undone, lost, onSaved, onPick }: {
  cur: Pick;
  judge: Judge;
  latest: { current: Judge };
  closed: boolean;
  editable: boolean;
  /** 評完之後要看的組；沒有就是 null */
  next: Pick | null;
  /** 還有別組沒評完（包含還沒上台的） */
  more: boolean;
  /** 已經鎖定、當時沒評完的組數 */
  shut: number;
  /** 這堂還有幾組沒評完 */
  undone: number;
  lost: PendingScore[];
  /** 這一格重新存了、或看過提示了（不給就是全部）：從「沒存到」拿掉 */
  onSaved: (p?: { course: CourseId; group: string; item: PendingScore['item'] }) => void;
  onPick: (p: Pick) => void;
}) {
  const { course, group } = cur;
  const jc = judge.state!.courses[course];
  const s: ScoreValues = judge.scoreOf(course, group);
  const left = missingItems(s);
  const slow = useAfter(judge.status === 'saving', 400);
  const offline = judge.status === 'offline';

  const lostBar = lost.length > 0 && (
    <div class="mx-lost" role="alert">
      <Icon name="alert" size={22} />
      <p>
        <strong>這 {lost.length} 筆沒存到，請告訴助教</strong>
        {lost.map((p) => (
          <span key={`${p.course}${p.group}${p.item}`}>
            {COURSE_SHORT[p.course]} {shortOf(p.group)} {CRITERIA.find((c) => c.key === p.item)?.label} {p.value ?? '清空'}
          </span>
        ))}
      </p>
      <button type="button" aria-label="知道了，關掉這個提示" onClick={() => onSaved()}>
        <Icon name="close" size={20} />
      </button>
    </div>
  );

  if (!jc.judging) {
    return (
      <section class="mx-score" id="score" tabIndex={-1} aria-label="評分">
        {lostBar}
        <div class="mx-nojudge">
          <strong>這堂不用評</strong>
          <p>可以看這一組的資料</p>
        </div>
        {next && (
          <button type="button" class="mx-next is-go" onClick={() => onPick(next)}>
            <span class="mx-next-label">
              {verb('去評', namedFrom(next, cur))}
              <Icon name="arrow" size={20} />
            </span>
          </button>
        )}
      </section>
    );
  }

  function pressNext() {
    // 按下去的那一刻才算：可能剛好在輸入框打完最後一項
    const lack = editable ? CRITERIA.find((c) => latest.current.scoreOf(course, group)[c.key] === null) : undefined;
    if (lack) {
      const el = document.getElementById(`crit-${lack.key}`);
      el?.scrollIntoView({ block: 'center' });
      // 手機不要自己跳出鍵盤：焦點放在第一個等級
      el?.querySelector<HTMLElement>(matchMedia('(pointer: coarse)').matches ? '.mx-grade' : 'input')?.focus({ preventScroll: true });
      return;
    }
    if (next) onPick(next);
  }

  const lack = editable && left > 0;
  const idle = !lack && !next;
  const saved = !offline && !slow;
  const label = lack
    ? `還有 ${left} 項沒評`
    : next
      ? verb('看', namedFrom(next, cur))
      : !editable
        ? '分數已鎖定'
        : more
          ? '等下一組上台'
          : shut > 0
            ? '能評的都評完了'
            : '全部評完了';

  return (
    <section class="mx-score" id="score" tabIndex={-1} aria-label="評分">
      {lostBar}
      <div class={`mx-save is-${!editable ? 'locked' : offline ? 'offline' : slow ? 'saving' : closed ? 'reopened' : left === CRITERIA.length ? 'new' : 'saved'}`} role="status">
        {!editable ? (
          <>
            <Icon name="lock" size={22} />
            <span>
              {closed ? '已封盤，分數鎖定' : '正在鎖定分數'}
              {closed && undone > 0 && <small>還有 {undone} 組沒評完，請助教重新開放</small>}
            </span>
          </>
        ) : offline ? (
          <>
            <Icon name="alert" size={22} />
            <span>
              還沒存到，連線恢復會自動送出<b>（{judge.pending} 筆）</b>
            </span>
          </>
        ) : slow ? (
          <>
            <Icon name="sync" size={22} />
            正在存
          </>
        ) : closed ? (
          <>
            <Icon name="unlock" size={22} />
            <span>助教重新開放，可以改分數</span>
            {left < CRITERIA.length && (
              <span class="mx-save-ok">
                <Icon name="check" size={18} stroke={3} />
                已儲存
              </span>
            )}
          </>
        ) : left === CRITERIA.length ? (
          '按了就自動儲存'
        ) : (
          <>
            <Icon name="check" size={22} stroke={3} />
            已儲存
          </>
        )}
      </div>
      {CRITERIA.map((c) => (
        <CriterionCard
          key={c.key}
          c={c}
          value={s[c.key]}
          read={() => latest.current.scoreOf(course, group)[c.key]}
          disabled={!editable}
          onSave={(v) => {
            onSaved({ course, group, item: c.key });
            latest.current.save(course, group, c.key, v);
          }}
        />
      ))}
      <button type="button" class={`mx-next${lack ? ' is-lack' : idle ? ' is-idle' : ' is-go'}`} aria-disabled={idle ? 'true' : undefined} onClick={pressNext}>
        <span class="mx-total">
          <span class="mx-sr">加權總分 </span>
          {scoreText(weightedTotal(s), '––')}
        </span>
        <span class="mx-next-label">
          {idle && <Icon name={editable ? 'check' : 'lock'} size={20} stroke={editable ? 3 : 2} />}
          <span>
            {idle && editable && more && saved && '已儲存，'}
            <span class="mx-nobr">{label}</span>
          </span>
          {!lack && !idle && <Icon name="arrow" size={20} />}
        </span>
      </button>
    </section>
  );
}
