// 管理員 ③ 業師評分：每堂一張表（列＝組、欄＝業師），封盤後由助教確認天使投資獎。
// 業師名單（事前準備分頁）也在這裡。另外放了後台幾個分頁共用的小工具：定時查詢、複製文字、換分頁。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { splitGroupLabel } from '../../shared/roster.ts';
import {
  CRITERIA,
  missingItems,
  scoreText,
  taipeiDateTime,
  type AdminJudge,
  type AdminScoreCourse,
  type AdminScoreGroup,
  type AdminScoring,
  type Score,
} from '../../shared/score.ts';
import { COURSE_IDS, type CourseId, type PublicState } from '../../shared/types.ts';
import { ApiError, rpc, storageGet, storageSet } from '../api.ts';
import { Card, Eyebrow, PhaseBadge, seriesColor } from '../ui/common.tsx';
import { presentingNow } from '../ui/Presenting.tsx';
import type { AdminCtx, Notify } from './AdminLive.tsx';

export const COURSE_NAME: Record<CourseId, string> = { wed: '週三 VSAI', thu: '週四 跨域' };
/** 放進句子裡的課名（英文後面留一個空格） */
export const COURSE_TEXT: Record<CourseId, string> = { wed: '週三 VSAI ', thu: '週四跨域' };
const DAY: Record<CourseId, string> = { wed: '週三', thu: '週四' };
export const shortGroup = (g: string) => splitGroupLabel(g).short;
const joinShort = (list: string[]) => list.map(shortGroup).join('、');

// ---------- 後台共用的小工具 ----------

/** 換到另一個分頁（Admin.tsx 監聽 lab-admin-tab） */
export function goAdminTab(tab: 'prep' | 'live' | 'scores' | 'peers' | 'results') {
  storageSet('lab.admin.tab', tab);
  window.dispatchEvent(new CustomEvent('lab-admin-tab', { detail: tab }));
}

/** 給業師、學生的網址（後台的上一層） */
export function siteUrl(): string {
  return new URL('../', location.href).href;
}

/** 重新抓一次盤況與帳號：評分的函式不會回傳這些 */
export function refreshOverview(ctx: AdminCtx): Promise<boolean> {
  return ctx.act('lab_admin_overview', {});
}

export interface Polled<T> {
  data: T | null;
  error: string | null;
  /** 操作後伺服器回傳的最新資料 */
  setData: (next: T) => void;
}

/** 每 intervalMs 查一次；分頁不在前景時停下來，回來馬上補查一次 */
export function usePoll<T>(ctx: AdminCtx, fn: string, intervalMs: number): Polled<T> {
  const { pw } = ctx;
  const [data, setState] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 每次查詢、寫入都編號：操作完成之前送出的查詢晚到時直接丟掉，畫面不會跳回舊的
  const seq = useRef(0);
  const applied = useRef(0);
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    let stopped = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    async function tick() {
      if (timer) clearTimeout(timer);
      timer = null;
      if (stopped || running || document.visibilityState === 'hidden') return;
      running = true;
      const id = ++seq.current;
      try {
        const fresh = await rpc<T>(fn, { pw });
        if (stopped) return;
        setError(null);
        if (id >= applied.current) {
          applied.current = id;
          setState(fresh);
        }
      } catch (err) {
        if (stopped) return;
        setError((err as Error).message);
        // 密碼換過了：交給後台統一處理（登出）
        if (err instanceof ApiError && err.code === 'unauthorized') void refreshOverview(ctxRef.current);
      } finally {
        running = false;
        if (!stopped) timer = setTimeout(tick, intervalMs);
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') void tick();
    };
    void tick();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [pw, fn, intervalMs]);

  const setData = useCallback((next: T) => {
    applied.current = ++seq.current;
    setState(next);
  }, []);
  return { data, error, setData };
}

/** 還沒有資料、或更新失敗時的一行提示 */
export function PollNote({ poll }: { poll: { data: unknown; error: string | null } }) {
  if (poll.error) {
    return (
      <p class="ads-offline" role="status">
        {poll.error.split('，')[0]}，自動重試中
      </p>
    );
  }
  return poll.data === null ? <div class="loading">載入中…</div> : null;
}

/** 複製文字；瀏覽器不給複製（例如不是 https）就開一個可以自己選取的框。node 要放在卡片外面 */
export function useCopy(notify: Notify) {
  const [text, setText] = useState<string | null>(null);
  const copy = useCallback(
    async (value: string, done = '已複製') => {
      try {
        await navigator.clipboard.writeText(value);
        notify(done);
      } catch {
        setText(value);
      }
    },
    [notify],
  );
  const node = text === null ? null : <CopyBox text={text} onClose={() => setText(null)} />;
  return { copy, node };
}

function CopyBox({ text, onClose }: { text: string; onClose: () => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    area.current?.focus();
    area.current?.select();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, []);
  return (
    <div class="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="copy-title">
        <h2 id="copy-title" class="modal-title">
          選取文字後複製
        </h2>
        <textarea ref={area} class="text-area ads-copy-area" readOnly rows={7} value={text} aria-labelledby="copy-title" onFocus={(e) => (e.target as HTMLTextAreaElement).select()} />
        <button type="button" class="btn ads-btn ads-ink" onClick={onClose}>
          關閉
        </button>
      </div>
    </div>
  );
}

export function CopyIcon() {
  return (
    <svg class="ads-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <path d="M8 8 H20 V21 H8 Z M16 8 V3 H4 V16 H8" />
    </svg>
  );
}
function WarnIcon() {
  return (
    <svg class="ads-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <path d="M12 3 L22 21 H2 Z M12 10 V15 M12 17 V19" />
    </svg>
  );
}
function CheckIcon() {
  return (
    <svg class="ads-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true">
      <path d="M4 12 L10 18 L20 6" />
    </svg>
  );
}

// ---------- 得獎組確認過、後來失效 ----------

interface Confirmed {
  group: string;
  at: number;
}
const CONFIRMED_KEY = 'lab.admin.angelConfirmed';
let confirmed: Partial<Record<CourseId, Confirmed>> = (() => {
  try {
    return JSON.parse(storageGet(CONFIRMED_KEY) ?? '{}') as Partial<Record<CourseId, Confirmed>>;
  } catch {
    return {};
  }
})();
function setConfirmed(c: CourseId, next: Confirmed | null) {
  const cur = confirmed[c];
  if ((cur?.at ?? null) === (next?.at ?? null) && cur?.group === next?.group) return;
  confirmed = { ...confirmed };
  if (next) confirmed[c] = next;
  else delete confirmed[c];
  storageSet(CONFIRMED_KEY, JSON.stringify(confirmed));
}

/** 業師評分的定時查詢；順便記住「確認過哪一組」，之後確認失效（分數、名單有變）才知道要提醒 */
export function useScoring(ctx: AdminCtx, intervalMs: number): Polled<AdminScoring> {
  const poll = usePoll<AdminScoring>(ctx, 'lab_admin_scoring', intervalMs);
  if (poll.data) {
    for (const c of COURSE_IDS) {
      const co = poll.data.courses[c];
      const closedAt = ctx.pub.courses[c].closedAt;
      if (co.confirmedAt !== null) setConfirmed(c, { group: co.angel[0], at: co.confirmedAt });
      // 重新開盤、改成手動選獎、或是上一次封盤的紀錄：不用提醒
      else if (co.phase !== 'closed' || co.angel.length > 0 || (closedAt !== null && (confirmed[c]?.at ?? closedAt) < closedAt)) setConfirmed(c, null);
    }
  }
  return poll;
}
/** 之前確認過、現在失效的得獎組；沒有就是 null */
export function lostConfirm(c: CourseId, co: AdminScoreCourse): string | null {
  return co.confirmedAt === null ? (confirmed[c]?.group ?? null) : null;
}
/** 助教自己取消或改成手動選獎：不是失效 */
export function forgetConfirm(c: CourseId) {
  setConfirmed(c, null);
}

// ---------- 分頁：業師評分 ----------

interface JudgeSaveResult {
  name: string;
  password: string | null;
  scoring: AdminScoring;
}

/** 這一場現在哪一組在台上（報告、演示、講評時段內） */
function onStage(pub: PublicState, c: CourseId, now: number): string | null {
  if (pub.active !== c) return null;
  const live = presentingNow(pub.courses[c], now);
  return live?.stage ? live.group : null;
}

export function ScoresTab({ ctx }: { ctx: AdminCtx }) {
  const { pub } = ctx;
  const poll = useScoring(ctx, 3000);
  const copy = useCopy(ctx.notify);
  const sc = poll.data;
  // 下半場進行中：週四放前面
  const order: CourseId[] = pub.active === 'thu' && pub.courses.thu.phase !== 'closed' ? ['thu', 'wed'] : ['wed', 'thu'];
  const courses = sc ? order.filter((c) => sc.courses[c].groups.length > 0) : [];
  const allPending = COURSE_IDS.every((c) => pub.courses[c].phase === 'pending');
  const start = sc && <StartCard ctx={ctx} poll={poll} sc={sc} ready={allPending} />;
  return (
    <div class="ads">
      <PollNote poll={poll} />
      {sc && allPending && start}
      {sc && courses.map((c) => <CourseScores key={c} ctx={ctx} poll={poll} sc={sc} c={c} copy={copy.copy} />)}
      {sc && courses.length === 0 && (
        <Card>
          <p class="ads-text">還沒有名單，到「事前準備」匯入</p>
        </Card>
      )}
      {sc && !allPending && start}
      {copy.node}
    </div>
  );
}

// ---------- 開始正式評分 ----------

function StartCard({ ctx, poll, sc, ready }: { ctx: AdminCtx; poll: Polled<AdminScoring>; sc: AdminScoring; ready: boolean }) {
  const [busy, setBusy] = useState(false);
  if (sc.officialAt !== null) {
    return (
      <p class="ads-started" role="status">
        <CheckIcon />
        正式評分已在 {taipeiDateTime(sc.officialAt)} 開始
      </p>
    );
  }
  const rehearsal = COURSE_IDS.reduce((n, c) => n + sc.courses[c].groups.reduce((m, g) => m + Object.values(g.cells).filter((s) => missingItems(s) < 3).length, 0), 0);
  async function start() {
    const ok = await ctx.ask({
      title: '開始正式評分？',
      body: '會清掉彩排時業師評的分數，只能按一次。學生互評不受影響',
      ok: '清掉彩排分數，開始',
      tone: 'danger',
    });
    if (!ok) return;
    setBusy(true);
    try {
      poll.setData(await rpc<AdminScoring>('lab_admin_scores_start', { pw: ctx.pw }));
      ctx.notify('彩排分數已清掉，開始正式評分');
    } catch (err) {
      ctx.notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section class="ads-start">
      <div class="ads-start-text">
        <h2 class="ads-h3">現在的分數是彩排</h2>
        <p class="ads-text">
          正式開始前按一次，清掉彩排的業師分數{rehearsal > 0 ? `（現在有 ${rehearsal} 筆）` : ''}。只能按一次，學生互評不受影響
        </p>
        {!ready && <p class="ads-note">兩場都是「未開盤」才能按</p>}
      </div>
      <button type="button" class="btn ads-btn ads-ink" disabled={!ready || busy} onClick={start}>
        開始正式評分
      </button>
    </section>
  );
}

// ---------- 一堂課 ----------

function CourseScores({ ctx, poll, sc, c, copy }: { ctx: AdminCtx; poll: Polled<AdminScoring>; sc: AdminScoring; c: CourseId; copy: (text: string, done?: string) => Promise<void> }) {
  const { pw, pub, now } = ctx;
  const co = sc.courses[c];
  const pc = pub.courses[c];
  const [busy, setBusy] = useState(false);
  const closed = co.phase === 'closed';
  const stage = onStage(pub, c, now);
  const judges = sc.judges.filter((j) => j.courses[c].judging);

  // 該評完了沒：封盤、暗盤時每一組都算；進行中只算報告完的組
  const due = (g: AdminScoreGroup) =>
    closed || co.phase === 'dark' || (g.group !== stage && (!!pc.presented[g.group] || Object.values(g.cells).some((s) => s.total !== null)));
  const dueGroups = co.groups.filter(due);
  const missing = judges
    .map((j) => ({ judge: j, items: dueGroups.map((g) => ({ group: g.group, n: missingItems(g.cells[j.name]) })).filter((x) => x.n > 0) }))
    .filter((m) => m.items.length > 0);

  /** 改一位業師在這一場的設定；確認過的得獎組會失效，所以盤況也要重抓 */
  async function saveJudge(name: string, patch: { judging?: boolean; reopened?: boolean }, done: string) {
    setBusy(true);
    try {
      const r = await rpc<JudgeSaveResult>('lab_admin_judge_save', { pw, name, courses: { [c]: patch } });
      poll.setData(r.scoring);
      ctx.notify(done);
      if (co.confirmedAt !== null) await refreshOverview(ctx);
      return true;
    } catch (err) {
      ctx.notify((err as Error).message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function reopen(name: string) {
    if (co.confirmedAt !== null) {
      const ok = await ctx.ask({
        title: `重新開放${name}評分？`,
        body: `${COURSE_TEXT[c]}已經確認${joinShort(co.angel)}得獎，重新開放後要再確認一次`,
        ok: '重新開放',
      });
      if (!ok) return;
    }
    await saveJudge(name, { reopened: true }, `${name}可以改${DAY[c]}的分數了`);
  }
  async function dropJudge(name: string) {
    const ok = await ctx.ask({
      title: `取消${name}參與${DAY[c]}評審？`,
      body: `${name}在${DAY[c]}評過的分數都不採計，天使投資獎和學期成績會重新算。之後可以在「事前準備」的業師名單勾回來`,
      ok: '取消參與評審',
    });
    if (ok) await saveJudge(name, { judging: false }, `${name}不參與${DAY[c]}評審`);
  }

  const itemText = (x: { group: string; n: number }) => (x.n === CRITERIA.length ? shortGroup(x.group) : `${shortGroup(x.group)}（差 ${x.n} 項）`);
  const remindOne = (m: (typeof missing)[number]) =>
    `${m.judge.name} 您好，${COURSE_TEXT[c]}還有 ${m.items.length} 組等您評分：${m.items.map(itemText).join('、')}\n打開 ${siteUrl()} 登入就能繼續評，謝謝您`;
  const remindAll = () =>
    `各位業師好，${COURSE_TEXT[c]}還有幾組等您評分：\n${missing.map((m) => `${m.judge.name}：${m.items.map(itemText).join('、')}`).join('\n')}\n打開 ${siteUrl()} 登入就能繼續評，謝謝`;

  const anyScore = co.groups.some((g) => Object.values(g.cells).some((s) => missingItems(s) < CRITERIA.length));
  const headline =
    judges.length === 0
      ? '沒有業師參與評審'
      : missing.length > 0
        ? `還差 ${missing.length} 位業師沒評完`
        : closed
          ? '業師都評完了'
          : anyScore && dueGroups.length > 0
            ? '報告完的組都評完了'
            : '還沒開始評分';

  return (
    <section class="ads-course" aria-label={`${COURSE_NAME[c]}業師評分`}>
      <header class="ads-head">
        <h2 class="ads-title">
          <span class="ads-course-name">{COURSE_NAME[c]}</span>
          <span class="ads-headline" role="status">
            {headline}
          </span>
        </h2>
        <PhaseBadge phase={co.phase} />
        {missing.length > 1 && (
          <button type="button" class="btn ads-btn ads-ink ads-remind-all" onClick={() => void copy(remindAll(), '已複製，可以貼給業師')}>
            <CopyIcon />
            提醒文字（全部）
          </button>
        )}
      </header>

      {judges.length === 0 && (
        <div class="ads-blocked">
          <p class="ads-text">到業師名單勾選這一場的評審，才能評分和確認得獎組</p>
          <button type="button" class="btn ads-btn" onClick={() => goAdminTab('prep')}>
            到業師名單
          </button>
        </div>
      )}

      {closed && judges.length > 0 && <ConfirmPanel ctx={ctx} poll={poll} sc={sc} c={c} missing={missing.length} busy={busy} setBusy={setBusy} />}

      {missing.length > 0 && (
        <>
          <ul class={`ads-missing${closed ? ' ads-missing-closed' : ''}`} aria-label="還沒評完的業師">
            {missing.map((m) => (
              <li key={m.judge.name}>
                <div class="ads-miss-who">
                  <strong>{m.judge.name}</strong>
                  <span class="ads-miss-groups">
                    {m.items.map((x) => (
                      <span key={x.group} class="ads-miss-chip">
                        {shortGroup(x.group)}
                        <small>{x.n === CRITERIA.length ? '未評' : `差 ${x.n} 項`}</small>
                      </span>
                    ))}
                  </span>
                </div>
                <div class="ads-miss-acts">
                  {closed &&
                    (m.judge.courses[c].reopened ? (
                      <span class="ads-tag ads-tag-ink">已重新開放，等他補評</span>
                    ) : (
                      <button type="button" class="btn ads-btn ads-ink" disabled={busy} onClick={() => void reopen(m.judge.name)}>
                        重新開放評分
                      </button>
                    ))}
                  {closed && (
                    <button type="button" class="btn ads-btn" disabled={busy} onClick={() => void dropJudge(m.judge.name)}>
                      取消參與評審
                    </button>
                  )}
                  <button type="button" class="btn ads-btn" onClick={() => void copy(remindOne(m), `已複製，可以貼給${m.judge.name}`)}>
                    <CopyIcon />
                    提醒文字
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {!closed && co.phase !== 'dark' && <p class="ads-note">正在台上和還沒上台的組先不列</p>}
        </>
      )}

      {judges.length > 0 && <ScoreTable ctx={ctx} sc={sc} c={c} judges={judges} stage={stage} due={due} />}

      {closed && judges.length > 0 && (
        <ReopenPanel judges={judges.filter((j) => !missing.some((m) => m.judge.name === j.name))} c={c} busy={busy} onOpen={reopen} onLock={(name) => saveJudge(name, { reopened: false }, `${name}的評分已鎖定`)} />
      )}
    </section>
  );
}

// ---------- 分數表 ----------

/** 平均顯示到小數 1 位；最高分和別組在 1 位時看起來一樣（86.03 和 85.98）就改成 2 位，不會誤會成同分 */
function angelDigits(co: AdminScoreCourse): 1 | 2 {
  const top = co.groups.find((g) => co.leaders.includes(g.group))?.angelAvg ?? null;
  if (top === null) return 1;
  return co.groups.some((g) => !co.leaders.includes(g.group) && g.angelAvg !== null && scoreText(g.angelAvg) === scoreText(top)) ? 2 : 1;
}

function homeText(j: AdminJudge): string {
  const days = COURSE_IDS.filter((c) => j.courses[c].home).map((c) => DAY[c]);
  return days.length === 2 ? '兩堂' : (days[0] ?? '未指定');
}

function ScoreTable({
  ctx,
  sc,
  c,
  judges,
  stage,
  due,
}: {
  ctx: AdminCtx;
  sc: AdminScoring;
  c: CourseId;
  judges: AdminJudge[];
  stage: string | null;
  due: (g: AdminScoreGroup) => boolean;
}) {
  const co = sc.courses[c];
  const [open, setOpen] = useState<{ group: string; judge: string } | null>(null);
  const homeN = judges.filter((j) => j.courses[c].home).length;
  const tie = co.leaders.length > 1;
  const digits = angelDigits(co);
  const won = co.confirmedAt !== null ? co.angel : [];
  const index = new Map(ctx.ov.courses[c].groups.map((g, i) => [g, i]));
  // 評過分、但這一場沒有參與評審的業師：不採計，也不佔一欄
  const ignored = sc.judges.filter((j) => !j.courses[c].judging && co.groups.some((g) => missingItems(g.cells[j.name]) < CRITERIA.length));
  // 這堂課還沒開始：整片都是未評，不用標顏色
  const idle = co.phase === 'pending' && !co.groups.some((g) => Object.values(g.cells).some((s) => missingItems(s) < CRITERIA.length));
  const detailId = `ads-detail-${c}`;

  return (
    <>
      {tie && co.phase !== 'closed' && (
        <p class="ads-tie" role="status">
          <WarnIcon />
          {joinShort(co.leaders)}同分，請業師討論
        </p>
      )}
      <div class="ads-scroll" role="region" aria-label={`${COURSE_NAME[c]}分數表`} tabIndex={0}>
        <table class={`ads-table${idle ? ' ads-idle' : ''}`}>
          <thead>
            <tr>
              <th scope="col" class="ads-col-group">
                組別<small>上台順序</small>
              </th>
              {judges.map((j) => (
                <th key={j.name} scope="col" class="ads-col-judge">
                  {j.name}
                  <small>{homeText(j)}</small>
                </th>
              ))}
              <th scope="col" class="ads-col-avg ads-col-angel">
                天使投資獎<small>全部業師平均</small>
              </th>
              <th scope="col" class="ads-col-avg">
                學期成績<small>只算{DAY[c]}業師</small>
              </th>
            </tr>
          </thead>
          <tbody>
            {co.groups.map((g, i) => {
              const { short, nick } = splitGroupLabel(g.group);
              const lead = co.leaders.includes(g.group);
              const isDue = due(g);
              const detail = open?.group === g.group && g.cells[open.judge] ? { judge: open.judge, score: g.cells[open.judge] } : null;
              return [
                <tr key={g.group} class={`${lead ? 'ads-lead' : ''}${stage === g.group ? ' ads-live' : ''}`}>
                  <th scope="row" class="ads-col-group">
                    <span class="ads-group">
                      <span class="ads-ord">{i + 1}</span>
                      <span class="swatch" style={{ background: seriesColor(index.get(g.group) ?? 0) }} aria-hidden="true" />
                      <span class="ads-group-text">
                        <span class="ads-group-short">
                          {short}
                          {stage === g.group && <span class="ads-tag ads-tag-ink">台上</span>}
                        </span>
                        {nick && <span class="ads-group-nick">{nick}</span>}
                      </span>
                    </span>
                  </th>
                  {judges.map((j) => (
                    <ScoreCell
                      key={j.name}
                      score={g.cells[j.name]}
                      due={isDue}
                      label={`${j.name}評${short}`}
                      open={detail?.judge === j.name}
                      controls={detailId}
                      onToggle={() => setOpen(detail?.judge === j.name ? null : { group: g.group, judge: j.name })}
                    />
                  ))}
                  <td class="ads-avg ads-col-angel">
                    <strong>{digits === 2 && g.angelAvg !== null ? g.angelAvg.toFixed(2) : scoreText(g.angelAvg, '—')}</strong>
                    <small>
                      {g.angelN} / {co.judges} 位
                    </small>
                    {won.includes(g.group) ? <span class="ads-tag ads-tag-ink">得獎組</span> : lead && <span class="ads-tag ads-tag-ink">{tie ? '同分最高' : '目前最高'}</span>}
                  </td>
                  <td class="ads-avg">
                    <strong>{scoreText(g.semAvg, '—')}</strong>
                    <small>
                      {g.semN} / {homeN} 位
                    </small>
                  </td>
                </tr>,
                detail && (
                  <tr key={`${g.group}|detail`} class="ads-detail-row">
                    <td colSpan={judges.length + 3}>
                      <ScoreDetail id={detailId} title={`${detail.judge}評${short}`} score={detail.score} onClose={() => setOpen(null)} />
                    </td>
                  </tr>
                ),
              ];
            })}
          </tbody>
        </table>
      </div>
      <p class="ads-note">
        點分數可以看三項和修改時間
        <span class="ads-swipe">，左右滑動看其他業師和平均</span>
        {homeN === 0 && `。還沒有業師屬於${DAY[c]}，學期成績算不出來，到業師名單勾選`}
        {ignored.length > 0 && `。沒參與評審、不採計：${ignored.map((j) => j.name).join('、')}`}
      </p>
    </>
  );
}

function ScoreCell({ score, due, label, open, controls, onToggle }: { score: Score | undefined; due: boolean; label: string; open: boolean; controls: string; onToggle: () => void }) {
  const n = missingItems(score);
  if (!score || n === CRITERIA.length) {
    return (
      <td class="ads-cell">
        <span class={`ads-none${due ? ' ads-due' : ''}`}>未評</span>
      </td>
    );
  }
  return (
    <td class="ads-cell">
      <button type="button" class={`ads-score${n > 0 ? (due ? ' ads-due' : ' ads-part') : ''}`} aria-expanded={open} aria-controls={open ? controls : undefined} aria-label={`${label}：${n > 0 ? `差 ${n} 項` : scoreText(score.total)}，看三項分數`} onClick={onToggle}>
        {n > 0 ? `差 ${n} 項` : scoreText(score.total)}
      </button>
    </td>
  );
}

function ScoreDetail({ id, title, score, onClose }: { id: string; title: string; score: Score; onClose: () => void }) {
  return (
    <div id={id} class="ads-detail" role="status">
      <strong class="ads-detail-title">{title}</strong>
      <dl>
        {CRITERIA.map((it) => (
          <div key={it.key}>
            <dt>
              {it.label} {it.tenths * 10}%
            </dt>
            <dd class={score[it.key] === null ? 'ads-detail-none' : ''}>{score[it.key] ?? '未評'}</dd>
          </div>
        ))}
        <div>
          <dt>加權總分</dt>
          <dd>{scoreText(score.total, '—')}</dd>
        </div>
        <div>
          <dt>最後修改</dt>
          <dd class="ads-detail-time">{taipeiDateTime(score.at)}</dd>
        </div>
      </dl>
      <button type="button" class="ads-x" aria-label="收起" onClick={onClose}>
        <svg class="ads-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path d="M5 5 L19 19 M19 5 L5 19" />
        </svg>
      </button>
    </div>
  );
}

// ---------- 封盤後：確認得獎組 ----------

function ConfirmPanel({
  ctx,
  poll,
  sc,
  c,
  missing,
  busy,
  setBusy,
}: {
  ctx: AdminCtx;
  poll: Polled<AdminScoring>;
  sc: AdminScoring;
  c: CourseId;
  missing: number;
  busy: boolean;
  setBusy: (v: boolean) => void;
}) {
  const { pw } = ctx;
  const co = sc.courses[c];
  const [pick, setPick] = useState<string | null>(null);
  const tie = co.leaders.length > 1;
  const chosen = tie ? (pick !== null && co.leaders.includes(pick) ? pick : null) : (co.leaders[0] ?? null);
  const lost = lostConfirm(c, co);
  const reopened = sc.judges.filter((j) => j.courses[c].judging && j.courses[c].reopened);
  const top = co.groups.find((g) => g.group === co.leaders[0])?.angelAvg ?? null;

  async function run(work: () => Promise<AdminScoring>, done: string, after?: () => void) {
    setBusy(true);
    try {
      const next = await work();
      after?.();
      poll.setData(next);
      ctx.notify(done);
      await refreshOverview(ctx);
    } catch (err) {
      ctx.notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  function confirmGroup(g: string) {
    void run(async () => {
      // 先把重新開放的業師鎖回去：不然頒獎到一半有人改分數，確認就失效了
      for (const j of reopened) await rpc<JudgeSaveResult>('lab_admin_judge_save', { pw, name: j.name, courses: { [c]: { reopened: false } } });
      return rpc<AdminScoring>('lab_admin_angel_confirm', { pw, course: c, grp: g });
    }, `${DAY[c]}天使投資獎：${shortGroup(g)}`);
  }
  async function cancel() {
    const ok = await ctx.ask({ title: `取消${DAY[c]}的確認？`, body: `${joinShort(co.angel)}不再是得獎組，頒獎前要再確認一次`, ok: '取消確認' });
    if (ok) await run(() => rpc<AdminScoring>('lab_admin_angel_cancel', { pw, course: c }), '已取消確認', () => forgetConfirm(c));
  }

  if (co.confirmedAt !== null) {
    const { short, nick } = splitGroupLabel(co.angel[0]);
    return (
      <div class="ads-confirm ads-confirm-done">
        <div class="ads-confirm-main" role="status">
          <span class="ads-kicker">
            <CheckIcon />
            天使投資獎
          </span>
          <strong class="ads-winner">
            {short}
            {nick && <small>{nick}</small>}
          </strong>
          <span>{ctx.pub.courses[c].angel !== null ? '已確認，頒獎時已經公開' : '已確認，頒獎走到這一步才會公開'}</span>
        </div>
        <button type="button" class="btn ads-btn ads-on-ink" disabled={busy} onClick={() => void cancel()}>
          取消確認
        </button>
      </div>
    );
  }
  return (
    <div class="ads-confirm">
      <h3 class="ads-h3">確認得獎組</h3>
      {lost && (
        <p class="ads-lost" role="alert">
          <WarnIcon />
          分數或業師名單有變動，原本確認的{shortGroup(lost)}失效了，請重新確認
        </p>
      )}
      {co.angel.length > 0 && <p class="ads-text">現在是手動選的{joinShort(co.angel)}，照分數確認後會換掉</p>}
      {missing > 0 ? (
        <p class="ads-text">
          <strong>還不能確認：有 {missing} 位業師沒評完</strong>
          <br />
          請他補評（重新開放評分），或是不採計他的分數（取消參與評審）
        </p>
      ) : co.leaders.length === 0 ? (
        <p class="ads-text">還沒有分數</p>
      ) : (
        <>
          {tie && (
            <>
              <p class="ads-text">
                <strong>
                  {joinShort(co.leaders)}同分（{scoreText(top)}）
                </strong>
                ，請業師討論後選一組
              </p>
              <div class="ads-picks" role="group" aria-label="同分的組別">
                {co.leaders.map((g) => (
                  <button key={g} type="button" class={`ads-pick${chosen === g ? ' on' : ''}`} aria-pressed={chosen === g} disabled={busy} onClick={() => setPick(chosen === g ? null : g)}>
                    <span class="ads-pick-box">{chosen === g && <CheckIcon />}</span>
                    <span>
                      {shortGroup(g)}
                      <small>{splitGroupLabel(g).nick}</small>
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
          <button type="button" class="ads-go" disabled={busy || chosen === null || !co.canConfirm} onClick={() => chosen && confirmGroup(chosen)}>
            {chosen ? `確認 ${shortGroup(chosen)} 得天使投資獎` : '先選一組'}
          </button>
          {reopened.length > 0 && <p class="ads-note">確認時會一起鎖定{reopened.map((j) => j.name).join('、')}的評分</p>}
        </>
      )}
    </div>
  );
}

/** 封盤後業師想改分數：單獨重新開放一位，改完再鎖回去 */
function ReopenPanel({ judges, c, busy, onOpen, onLock }: { judges: AdminJudge[]; c: CourseId; busy: boolean; onOpen: (name: string) => Promise<void>; onLock: (name: string) => Promise<boolean> }) {
  const opened = judges.filter((j) => j.courses[c].reopened);
  const rest = judges.filter((j) => !j.courses[c].reopened);
  return (
    <>
      {opened.map((j) => (
        <p key={j.name} class="ads-opened">
          <span>
            <strong>{j.name}</strong> 現在可以改分數
          </span>
          <button type="button" class="btn ads-btn" disabled={busy} onClick={() => void onLock(j.name)}>
            鎖定
          </button>
        </p>
      ))}
      {rest.length > 0 && (
        <details class="ads-reopen">
          <summary>業師想改分數</summary>
          <p class="ads-text">選一位重新開放，其他業師的分數還是鎖著</p>
          <div class="ads-picks">
            {rest.map((j) => (
              <button key={j.name} type="button" class="btn ads-btn" disabled={busy} onClick={() => void onOpen(j.name)}>
                開放{j.name}
              </button>
            ))}
          </div>
        </details>
      )}
    </>
  );
}

// ---------- 業師名單（事前準備分頁） ----------

interface Issued {
  name: string;
  password: string;
}
/** 剛產生的密碼只看得到這一次：放在記憶體，切分頁回來還在，重新整理就沒了 */
let issued: Issued[] = [];

type JudgeField = 'home' | 'judging';
const tickKey = (name: string, c: CourseId, f: JudgeField) => `${name}|${c}|${f}`;
const nameKey = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

/** 業師名單（事前準備分頁） */
export function JudgesCard({ ctx }: { ctx: AdminCtx }) {
  const { pw } = ctx;
  const poll = useScoring(ctx, 10_000);
  const copy = useCopy(ctx.notify);
  const [shown, setShown] = useState<Issued[]>(issued);
  const [busy, setBusy] = useState(false);
  // 打勾先顯示，存好或失敗再拿掉：失敗就會退回伺服器上的樣子
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const keep = (next: Issued[]) => {
    issued = next;
    setShown(next);
  };
  const addIssued = (name: string, password: string) => keep([{ name, password }, ...issued.filter((x) => x.name !== name)]);

  const judges = poll.data?.judges ?? [];
  const checked = (j: AdminJudge, c: CourseId, f: JudgeField) => ticks[tickKey(j.name, c, f)] ?? j.courses[c][f];

  async function tick(j: AdminJudge, c: CourseId, f: JudgeField, value: boolean) {
    const sure = f === 'judging' && poll.data?.courses[c].confirmedAt != null;
    if (sure) {
      const ok = await ctx.ask({
        title: `${value ? '加入' : '取消'}${j.name}參與${DAY[c]}評審？`,
        body: `${DAY[c]}已經確認得獎組，改了要到「業師評分」再確認一次`,
        ok: value ? '加入' : '取消參與',
      });
      if (!ok) return;
    }
    const key = tickKey(j.name, c, f);
    setTicks((t) => ({ ...t, [key]: value }));
    // 一筆一筆送：連點兩下時不會後發先至
    const job = queue.current.then(async () => {
      try {
        const r = await rpc<JudgeSaveResult>('lab_admin_judge_save', { pw, name: j.name, courses: { [c]: { [f]: value } } });
        poll.setData(r.scoring);
        if (sure) await refreshOverview(ctx);
      } catch (err) {
        ctx.notify(`沒存到，請再按一次：${(err as Error).message}`, 'error');
      } finally {
        setTicks((t) => {
          if (t[key] !== value) return t;
          const next = { ...t };
          delete next[key];
          return next;
        });
      }
    });
    queue.current = job;
    await job;
  }

  async function resetPassword(j: AdminJudge) {
    const ok = await ctx.ask({ title: `重設${j.name}的密碼？`, body: '會產生一組新密碼，原本的密碼不能再用，已經登入的裝置要重新登入。評過的分數不受影響', ok: '重設密碼' });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await rpc<JudgeSaveResult>('lab_admin_judge_save', { pw, name: j.name, courses: {}, reset_password: true });
      poll.setData(r.scoring);
      if (r.password) addIssued(r.name, r.password);
      ctx.notify(`${r.name}的密碼已重設`);
    } catch (err) {
      ctx.notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function remove(j: AdminJudge) {
    const ok = await ctx.ask({ title: `刪除${j.name}？`, body: '他的帳號和投資會一起刪除。評過分的業師不能刪除，可以改成取消參與評審', ok: '刪除', tone: 'danger' });
    if (!ok) return;
    setBusy(true);
    // 失敗時（例如評過分）act 會顯示伺服器的說明
    if (await ctx.act('lab_admin_account_delete', { name: j.name }, `已刪除${j.name}`)) {
      keep(issued.filter((x) => x.name !== j.name));
      try {
        poll.setData(await rpc<AdminScoring>('lab_admin_scoring', { pw }));
      } catch {
        // 下一次定時查詢會補上
      }
    }
    setBusy(false);
  }

  async function add(name: string, home: Record<CourseId, boolean>, password: string): Promise<boolean> {
    if (judges.some((j) => nameKey(j.name) === nameKey(name))) {
      ctx.notify(`名單上已經有「${name.trim()}」`, 'error');
      return false;
    }
    setBusy(true);
    try {
      const r = await rpc<JudgeSaveResult>('lab_admin_judge_save', {
        pw,
        name,
        courses: { wed: { home: home.wed, judging: true }, thu: { home: home.thu, judging: true } },
        password: password.trim() || null,
      });
      poll.setData(r.scoring);
      if (r.password) addIssued(r.name, r.password);
      ctx.notify(`已新增${r.name}`);
      // 帳號數、準備檢查也要跟著更新
      void refreshOverview(ctx);
      return true;
    } catch (err) {
      ctx.notify((err as Error).message, 'error');
      return false;
    } finally {
      setBusy(false);
    }
  }

  const loginText = (x: Issued) => `${x.name} 您好，這是期末提報的評分網址：\n${siteUrl()}\n姓名：${x.name}\n密碼：${x.password}`;

  return (
    <>
      <Card id="prep-judges" class="adj">
        <h2 class="card-title">
          <Eyebrow>業師名單 · 評分</Eyebrow>
        </h2>
        <p class="ads-text">屬於這堂課的業師，分數才算進學期成績；參與評審的業師，分數算進天使投資獎</p>
        <PollNote poll={poll} />

        {shown.map((x) => (
          <div key={x.name} class="adj-issued" role="status">
            <div class="adj-issued-text">
              <span>
                <strong>{x.name}</strong> 的密碼，只會出現這一次
              </span>
              <code class="adj-code">{x.password}</code>
            </div>
            <div class="adj-issued-acts">
              <button type="button" class="btn ads-btn ads-ink" onClick={() => void copy.copy(x.password, '已複製密碼')}>
                <CopyIcon />
                複製密碼
              </button>
              <button type="button" class="btn ads-btn" onClick={() => void copy.copy(loginText(x), '已複製登入說明')}>
                <CopyIcon />
                複製登入說明
              </button>
              <button type="button" class="btn ads-btn" onClick={() => keep(issued.filter((y) => y.name !== x.name))}>
                記好了
              </button>
            </div>
          </div>
        ))}

        {poll.data && judges.length === 0 && <p class="ads-text">還沒有業師，在下面新增</p>}
        {judges.length > 0 && (
          <>
            <div class="adj-row adj-row-head" aria-hidden="true">
              <span>業師</span>
              <span>屬於哪堂課</span>
              <span>參與評審</span>
              <span />
            </div>
            <ul class="adj-list">
              {judges.map((j) => (
                <li key={j.name} class="adj-row">
                  <div class="adj-who">
                    <strong>{j.name}</strong>
                    <span class={!j.hasPassword ? 'adj-nopw' : j.loggedIn ? 'adj-in' : 'adj-out'}>{!j.hasPassword ? '沒有密碼，請重設' : j.loggedIn ? '登入過' : '還沒登入'}</span>
                  </div>
                  <Ticks title="屬於哪堂課" name={j.name} f="home" get={(c) => checked(j, c, 'home')} set={(c, v) => void tick(j, c, 'home', v)} />
                  <Ticks title="參與評審" name={j.name} f="judging" get={(c) => checked(j, c, 'judging')} set={(c, v) => void tick(j, c, 'judging', v)} />
                  <div class="adj-acts">
                    <button type="button" class="ads-link" disabled={busy} aria-label={`重設${j.name}的密碼`} onClick={() => void resetPassword(j)}>
                      重設密碼
                    </button>
                    <button type="button" class="ads-link" disabled={busy} aria-label={`刪除${j.name}`} onClick={() => void remove(j)}>
                      刪除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
        {poll.data && <AddJudge busy={busy} onAdd={add} />}
      </Card>
      {copy.node}
    </>
  );
}

function Ticks({ title, name, f, get, set }: { title: string; name: string; f: JudgeField; get: (c: CourseId) => boolean; set: (c: CourseId, v: boolean) => void }) {
  return (
    <fieldset class="adj-ticks">
      <legend>
        <span class="ads-sr">{name}</span>
        {title}
      </legend>
      {COURSE_IDS.map((c) => (
        <label key={c} class="adj-tick">
          <input
            type="checkbox"
            name={`${f}-${c}`}
            checked={get(c)}
            onChange={(e) => {
              const el = e.target as HTMLInputElement;
              const value = el.checked;
              // 畫面以 get() 為準：先還原，存成功才真的改變
              el.checked = get(c);
              set(c, value);
            }}
          />
          <span>
            {DAY[c]}
            {f === 'home' && <span class="adj-long"> {COURSE_NAME[c].split(' ')[1]}</span>}
          </span>
        </label>
      ))}
      {f === 'home' && !COURSE_IDS.some(get) && <span class="adj-warn">還沒選</span>}
    </fieldset>
  );
}

function AddJudge({ busy, onAdd }: { busy: boolean; onAdd: (name: string, home: Record<CourseId, boolean>, password: string) => Promise<boolean> }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [home, setHome] = useState<Record<CourseId, boolean>>({ wed: false, thu: false });
  async function submit(e: Event) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    if (await onAdd(name, home, password)) {
      setName('');
      setPassword('');
      setHome({ wed: false, thu: false });
    }
  }
  return (
    <form class="adj-add" onSubmit={submit}>
      <h3 class="ads-h3">新增業師</h3>
      <div class="adj-add-grid">
        <label class="adj-field">
          <span>姓名</span>
          <input class="text-input" value={name} maxLength={40} autocomplete="off" onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        </label>
        <label class="adj-field">
          <span>密碼（空白就自動產生）</span>
          <input class="text-input" value={password} maxLength={40} autocomplete="off" autocapitalize="off" spellcheck={false} onInput={(e) => setPassword((e.target as HTMLInputElement).value)} />
        </label>
        <Ticks title="屬於哪堂課" name="新業師" f="home" get={(c) => home[c]} set={(c, v) => setHome((h) => ({ ...h, [c]: v }))} />
        <button type="submit" class="btn ads-btn ads-main" disabled={busy || !name.trim()}>
          新增業師
        </button>
      </div>
    </form>
  );
}
