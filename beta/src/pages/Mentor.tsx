// 業師：評分＋投資。評分的資料與儲存在 use-judge.ts（每按一次就存，斷網會留著補送）。
import { useEffect, useRef, useState } from 'preact/hooks';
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
import { COURSE_IDS, COURSE_INFO, type CourseId, type PublicState } from '../../shared/types.ts';
import { useJudge, type Judge } from '../use-judge.ts';
import type { PendingScore } from '../save-queue.ts';
import { Logo, useToast } from '../ui/common.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { presentingNow, type PresentingNow } from '../ui/Presenting.tsx';
import { CriterionCard } from '../ui/score/CriterionCard.tsx';
import { GroupInfo, useJudgeGroup } from '../ui/score/GroupInfo.tsx';
import { COURSE_NAME, GroupList, samePick, type Pick } from '../ui/score/GroupList.tsx';
import { Icon } from '../ui/score/icons.tsx';
import type { PageProps } from './Home.tsx';
import { Market } from './Student.tsx';

const STAGE_LABEL: Record<string, string> = { pitch: '簡報', demo: '演示', review: '講評' };
/** 倒數剩這麼多就變醒目 */
const SOON_MS = 5 * 60_000;

const shortOf = (group: string) => splitGroupLabel(group).short;
/** 後面要接中文字時用：組名是英文或數字結尾就空一格 */
const named = (group: string) => shortOf(group).replace(/([A-Za-z0-9])$/, '$1 ');
const minSec = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒` : `${s} 秒`;
};

export function Mentor(props: PageProps) {
  const { token, live, now, onLogout } = props;
  const pub = live.pub!;
  const me = live.me!;
  const toast = useToast();
  const confirm = useConfirm();
  const [tab, setTab] = useState<'score' | 'invest'>('score');
  const [picked, setPicked] = useState<Pick | null>(null);
  // 伺服器不收的分數（例如斷網時改的，連上時已經封盤）：留在畫面上，直到按掉
  const [lost, setLost] = useState<PendingScore[]>([]);

  const phaseKey = COURSE_IDS.map((c) => `${pub.courses[c].phase}:${pub.courses[c].closedAt ?? ''}`).join('|');
  const judge = useJudge({
    token,
    name: me.name,
    phaseKey,
    onError: (message, p) => {
      toast.show(`${named(p.group)}沒存到：${message}`, 'error');
      setLost((l) => [...l.filter((x) => !(x.course === p.course && x.group === p.group && x.item === p.item)), p]);
    },
    onSession: (message) => onLogout(message),
  });
  const latest = useRef(judge);
  latest.current = judge;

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
  const judging: Record<CourseId, boolean> = {
    wed: judge.state?.courses.wed.judging ?? false,
    thu: judge.state?.courses.thu.judging ?? false,
  };
  const missing = (c: CourseId, g: string) => missingItems(judge.scoreOf(c, g));
  const todo = (c: CourseId, g: string) => canEdit(c) && missing(c, g) > 0;

  const all: Pick[] = COURSE_IDS.flatMap((course) => event.orders[course].map((group) => ({ course, group })));
  const onStage: Pick | null = (() => {
    const c = stage[pub.active] ? pub.active : COURSE_IDS.find((x) => stage[x]);
    return c ? { course: c, group: stage[c]!.group } : null;
  })();
  // 下一組：正在台上的優先，再來照順序找還沒評完的（找到最後一組再繞回來）
  const nextOf = (from: Pick | null): Pick | null => {
    if (onStage && !samePick(onStage, from) && todo(onStage.course, onStage.group)) return onStage;
    const i = all.findIndex((p) => samePick(p, from));
    return [...all.slice(i + 1), ...all.slice(0, Math.max(0, i))].find((p) => todo(p.course, p.group)) ?? null;
  };

  // 第一次進來：正在台上的組 → 第一個沒評完的 → 第一組。之後台上換組不會自動切走
  const valid = picked && event.orders[picked.course].includes(picked.group) ? picked : null;
  const first =
    judge.state && !valid
      ? ((onStage && judging[onStage.course] ? onStage : null) ??
        all.find((p) => todo(p.course, p.group)) ??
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
  function go(p: Pick) {
    setPicked(p);
    // 捲到很下面看資料時換組：回到這一組的最上面
    const el = main.current;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: 'start' });
  }

  async function logout() {
    if (latest.current.pending > 0) {
      const ok = await confirm.ask({
        title: `還有 ${latest.current.pending} 筆分數沒存到`,
        body: <p>先不要登出，連上網路就會自動送出。現在登出的話，要在這台裝置重新登入才會補送</p>,
        ok: '還是要登出',
        tone: 'danger',
      });
      if (!ok) return;
    }
    onLogout();
  }

  function show(t: 'score' | 'invest') {
    setTab(t);
    window.scrollTo(0, 0);
  }

  // 分數送不出去就是沒連上，不用等定時查詢也失敗
  const connected = live.connected && judge.status !== 'offline';
  const mark = nextMark(event, now);
  const soon = mark !== null && (mark.kind === 'break' || mark.kind === 'end') && mark.leftMs <= SOON_MS;

  return (
    <div class="mentor">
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
          <div class={`mx-mark${soon ? ' is-soon' : ''}`}>
            <Icon name="clock" size={22} />
            <span>
              {mark.kind === 'break' || mark.kind === 'end' ? (
                <>
                  <span class="mx-mark-far">距離</span>
                  {mark.label.replace(/^距離/, '')}
                </>
              ) : (
                mark.label
              )}
            </span>
            {mark.kind !== 'over' && <strong>{longCountdown(mark.leftMs)}</strong>}
          </div>
        )}
        <div class="mx-me">
          <span class={`mx-conn${connected ? '' : ' is-off'}`} role="status">
            <i aria-hidden="true" />
            <span>{connected ? '已連線' : '重新連線中'}</span>
          </span>
          <span class="mx-name">
            <Icon name="person" size={20} />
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
            live={{ wed: stage.wed?.group ?? null, thu: stage.thu?.group ?? null }}
            judging={judging}
            missing={missing}
            onPick={go}
          />
          <main class={`mx-main${COURSE_IDS.some((c) => judging[c] && pub.courses[c].phase === 'dark') ? ' is-dark' : ''}`} ref={main}>
            {COURSE_IDS.map((c) => (
              <DarkBar key={c} course={c} pub={pub} now={now} show={judging[c]} cur={cur} missing={missing} onPick={go} />
            ))}
            <GroupHead cur={cur} pub={pub} event={event} onStage={onStage} stage={onStage ? stage[onStage.course] : null} onPick={go} />
            <div class="mx-work">
              <ScorePanel
                key={`${cur.course}|${cur.group}`}
                cur={cur}
                judge={judge}
                latest={latest}
                closed={pub.courses[cur.course].phase === 'closed'}
                editable={canEdit(cur.course)}
                next={nextOf(cur)}
                lost={lost}
                onClearLost={() => setLost([])}
                onBad={() => toast.show('分數要是 0 到 100 的整數', 'error')}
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
    <section class="mx-dark" aria-label={`${COURSE_NAME[course]}快要鎖定分數`}>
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
        <small>{COURSE_NAME[course]}</small>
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

/** 組名、題目、組員、現在台上是哪一組 */
function GroupHead({ cur, pub, event, onStage, stage, onPick }: {
  cur: Pick;
  pub: PublicState;
  event: EventInfo;
  onStage: Pick | null;
  stage: PresentingNow | null;
  onPick: (p: Pick) => void;
}) {
  const g = pub.courses[cur.course].groups.find((x) => x.id === cur.group);
  const { short, nick } = splitGroupLabel(cur.group);
  const slot = slotOf(event, cur.course, cur.group);
  const here = samePick(cur, onStage);
  const part = stage && (
    <span class="mx-stage-part">
      {stage.stage ? (
        <>
          {STAGE_LABEL[stage.stage.key] ?? stage.stage.label} 剩 <b>{countdown(stage.leftMs)}</b>
        </>
      ) : (
        '講評時間到'
      )}
    </span>
  );
  return (
    <header class="mx-group">
      <div class="mx-group-name">
        <h1>
          {nick && <span class="mx-no">{short}</span>}
          {nick || short}
        </h1>
        {g?.slogan && <p class="mx-slogan">{g.slogan}</p>}
        <p class="mx-group-meta">
          <span>
            {COURSE_NAME[cur.course]}
            {slot && ` ${taipeiTime(slot.from)} 上台`}
          </span>
          {g && g.memberNames.length > 0 && <span>{g.memberNames.join('、')}</span>}
        </p>
      </div>
      {onStage && !here ? (
        <button type="button" class="mx-stage is-other" onClick={() => onPick(onStage)}>
          <Icon name="mic" size={22} />
          <strong>{named(onStage.group)}上台了，切過去</strong>
          {part}
          <Icon name="arrow" size={20} />
        </button>
      ) : here || pub.courses[pub.active].phase === 'open' ? (
        <div class={`mx-stage${here ? ' is-here' : ''}`}>
          <Icon name="mic" size={22} />
          <strong>{here ? '正在台上' : '現在沒有人在台上'}</strong>
          {here && part}
        </div>
      ) : null}
      {/* 倒數每秒會變，不放進即時朗讀；只在換組時唸一次 */}
      <span class="mx-sr" role="status">
        {onStage && !here ? `${named(onStage.group)}上台了` : ''}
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

function ScorePanel({ cur, judge, latest, closed, editable, next, lost, onClearLost, onBad, onPick }: {
  cur: Pick;
  judge: Judge;
  latest: { current: Judge };
  closed: boolean;
  editable: boolean;
  next: Pick | null;
  lost: PendingScore[];
  onClearLost: () => void;
  onBad: () => void;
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
            {COURSE_NAME[p.course]} {shortOf(p.group)} {CRITERIA.find((c) => c.key === p.item)?.label} {p.value ?? '清空'}
          </span>
        ))}
      </p>
      <button type="button" aria-label="知道了，關掉這個提示" onClick={onClearLost}>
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
          <button type="button" class="mx-next" onClick={() => onPick(next)}>
            <span class="mx-next-label">
              去評{COURSE_INFO[next.course].day}{shortOf(next.group)}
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
      el?.querySelector('input')?.focus({ preventScroll: true });
      return;
    }
    if (next) onPick(next);
  }

  const label = editable && left > 0 ? `還有 ${left} 項沒評` : !next ? (editable ? '全部評完了' : '分數已鎖定') : !editable ? '看下一組' : offline ? '還沒存到，看下一組' : slow ? '正在存，看下一組' : '已儲存，看下一組';
  const idle = !next && (left === 0 || !editable);

  return (
    <section class="mx-score" id="score" tabIndex={-1} aria-label="評分">
      {lostBar}
      <div class={`mx-save is-${!editable ? 'locked' : offline ? 'offline' : slow ? 'saving' : closed ? 'reopened' : 'saved'}`} role="status">
        {!editable ? (
          <>
            <Icon name="lock" size={22} />
            {closed ? '已封盤，分數鎖定' : '正在鎖定分數'}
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
            <span>助教重新開放你補評分</span>
            {left < CRITERIA.length && (
              <span class="mx-save-ok">
                <Icon name="check" size={18} stroke={3} />
                已儲存
              </span>
            )}
          </>
        ) : left === CRITERIA.length ? (
          <>
            <Icon name="check" size={22} />
            按了就自動儲存
          </>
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
          onSave={(v) => latest.current.save(course, group, c.key, v)}
          onBad={onBad}
        />
      ))}
      <button type="button" class="mx-next" aria-disabled={idle ? 'true' : undefined} onClick={pressNext}>
        <span class="mx-total">
          <span class="mx-sr">加權總分 </span>
          {scoreText(weightedTotal(s), '––')}
        </span>
        <span class="mx-next-label">
          {label}
          {idle ? <Icon name={editable ? 'check' : 'lock'} size={20} /> : left === 0 || !editable ? <Icon name="arrow" size={20} /> : null}
        </span>
      </button>
    </section>
  );
}
