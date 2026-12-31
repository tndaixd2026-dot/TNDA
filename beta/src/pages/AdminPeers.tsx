// 管理員 ④ 學生互評：誰還沒填、每個人的系統成績，和助教能做的事（延長、調整、看原始內容）。
import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { PEER_ITEMS, PEER_ROLE_Q, PEER_THANKS_Q, scoreText, taipeiDateTime, type AdminPeer, type AdminPeerStudent, type PeerRawForm } from '../../shared/score.ts';
import { COURSE_IDS, courseLabel, type CourseId } from '../../shared/types.ts';
import { rpc } from '../api.ts';
import { Card, GroupName } from '../ui/common.tsx';
import type { AdminCtx, Notify } from './AdminLive.tsx';
import { CopyIcon, PollNote, openUrlText, shortGroup, useCopy, usePoll } from './AdminScores.tsx';

const DAY_MS = 86_400_000;
/** 延長的上限（2099 年）：避免年份打錯 */
const MAX_TIME = 4_102_444_800_000;
type Mode = 'raw' | 'extend' | 'adjust';
type RawCache = Partial<Record<CourseId, PeerRawForm[]>>;

/** 截止時間剛好是半夜 12 點時，寫成前一天的 23:59，不會看錯天 */
const shown = (t: number) => ((t + 8 * 3_600_000) % DAY_MS === 0 ? t - 60_000 : t);
const deadlineText = (t: number) => taipeiDateTime(shown(t));
/** 毫秒 ⇄ datetime-local 的文字（一律當成台灣時間） */
function toLocalInput(t: number): string {
  return new Date(t + 8 * 3_600_000).toISOString().slice(0, 16);
}
function fromLocalInput(s: string): number {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) ? Date.parse(`${s.slice(0, 16)}:00+08:00`) : NaN;
}
const deadlineOf = (peer: AdminPeer, s: AdminPeerStudent) => Math.max(peer.closeAt, s.extendUntil ?? 0);
const isExtended = (peer: AdminPeer, s: AdminPeerStudent) => s.extendUntil !== null && s.extendUntil > peer.closeAt;

const EMPTY: AdminPeerStudent[] = [];
const NONE: ReadonlySet<string> = new Set();
/** 有人已經送出，卻沒評到現在的某位組員（送出後換過組） */
function hasGap(students: AdminPeerStudent[]): boolean {
  return students.some((s) => s.raters < students.filter((m) => m.group === s.group && m.name !== s.name && m.submittedAt !== null).length);
}
/** 已經送出、但還要補評新組員的人 */
function partialRaters(students: AdminPeerStudent[], forms: PeerRawForm[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const f of forms) {
    const me = students.find((s) => s.name === f.rater);
    if (!me || me.submittedAt === null) continue;
    const rated = new Set(f.items.map((it) => it.target));
    if (students.some((m) => m.group === me.group && !rated.has(m.name))) out.add(me.name);
  }
  return out;
}

export function PeersTab({ ctx }: { ctx: AdminCtx }) {
  const { pw, notify } = ctx;
  const poll = usePoll<AdminPeer>(ctx, 'lab_admin_peer', 10_000);
  const copy = useCopy(notify);
  // 先看跨域：只有這堂的互評算成績
  const [course, setCourse] = useState<CourseId>('thu');
  const [raw, setRaw] = useState<RawCache>({});
  const peer = poll.data;
  const students = peer?.courses[course] ?? EMPTY;

  const loadRaw = useCallback(
    async (c: CourseId) => {
      const r = await rpc<{ course: CourseId; forms: PeerRawForm[] }>('lab_admin_peer_raw', { pw, course: c });
      setRaw((old) => ({ ...old, [c]: r.forms }));
    },
    [pw],
  );

  // 送出之後組員換過：已送出的人少評了新組員。平常人數對得起來就不用查，對不起來才去看原始內容找是誰
  const gapSig = useMemo(() => (hasGap(students) ? students.map((s) => `${s.group}|${s.name}|${s.submittedAt ?? ''}`).join('\n') : ''), [students]);
  useEffect(() => {
    if (gapSig) loadRaw(course).catch(() => undefined);
  }, [gapSig, course, loadRaw]);
  const partial = useMemo(() => (gapSig ? partialRaters(students, raw[course] ?? []) : NONE), [gapSig, students, raw, course]);

  // 後台每 0.25 秒重畫一次（倒數用）：名單很長，資料沒變就不重算
  const list = useMemo(
    () =>
      peer && (
        <PeerList
          key={course}
          pw={pw}
          c={course}
          peer={peer}
          students={students}
          partial={partial}
          raw={raw[course] ?? null}
          loadRaw={loadRaw}
          setPeer={poll.setData}
          notify={notify}
        />
      ),
    [peer, course, raw, partial, pw, loadRaw, poll.setData, notify],
  );

  if (!peer) {
    return (
      <div class="adp">
        <PollNote poll={poll} />
      </div>
    );
  }

  const now = ctx.now;
  const state = now < peer.openAt ? `還沒開放，${taipeiDateTime(peer.openAt)} 開始` : now < peer.closeAt ? `開放中，到 ${deadlineText(peer.closeAt)} 截止` : `已在 ${deadlineText(peer.closeAt)} 截止`;
  const todo = students.filter((s) => s.submittedAt === null || partial.has(s.name));
  const short = todo.filter((s) => s.submittedAt !== null).map((s) => s.name);
  const groups = [...new Set(students.map((s) => s.group))];
  const todoText = () =>
    [
      `${courseLabel(course)}互評還沒填完（${todo.length} 人）`,
      ...groups
        .map((g) => ({ g, names: todo.filter((s) => s.group === g).map((s) => s.name) }))
        .filter((x) => x.names.length > 0)
        .map((x) => `${shortGroup(x.g)}：${x.names.join('、')}`),
      ...(short.length > 0 ? [`組員有換過，已經送出的也要補填新組員：${short.join('、')}`] : []),
      ...(now < peer.closeAt ? [`${deadlineText(peer.closeAt)} 截止，${openUrlText()}登入就能填`] : []),
    ].join('\n');

  return (
    <div class="adp">
      <PollNote poll={poll} />
      <section class="adp-top">
        <p class="adp-state" role="status">
          {state}
        </p>
        <div class="adp-courses" role="group" aria-label="看哪一堂課">
          {COURSE_IDS.map((c) => {
            const all = peer.courses[c];
            const done = all.filter((s) => s.submittedAt !== null).length - (c === course ? partial.size : 0);
            return (
              <button key={c} type="button" class={`adp-course${course === c ? ' on' : ''}`} aria-pressed={course === c} onClick={() => setCourse(c)}>
                <span class="adp-course-name">{courseLabel(c)}</span>
                <span class="adp-course-n">
                  <strong>{done}</strong> / {all.length} 人送出
                </span>
                <span class="adp-course-use">{c === 'thu' ? '占學期成績 30%' : '不計分，只當參考'}</span>
              </button>
            );
          })}
        </div>
      </section>

      {students.length === 0 ? (
        <Card>
          <p class="ads-text">這堂課還沒有名單，到「事前準備」匯入</p>
        </Card>
      ) : (
        <>
          <div class="adp-bar">
            <p class="ads-text">{todo.length === 0 ? '全部送出了' : `還有 ${todo.length} 人沒填完${short.length ? `，其中 ${short.length} 人要補填新組員` : ''}`}</p>
            {todo.length > 0 && (
              <button type="button" class="btn ads-btn ads-ink" onClick={() => void copy.copy(todoText(), '已複製沒填完的名單')}>
                <CopyIcon />
                複製沒填完的名單
              </button>
            )}
          </div>
          {list}
        </>
      )}
      {copy.node}
    </div>
  );
}

// ---------- 名單 ----------

interface ListProps {
  pw: string;
  c: CourseId;
  peer: AdminPeer;
  students: AdminPeerStudent[];
  /** 已送出、但還要補評新組員的人 */
  partial: ReadonlySet<string>;
  raw: PeerRawForm[] | null;
  loadRaw: (c: CourseId) => Promise<void>;
  setPeer: (next: AdminPeer) => void;
  notify: Notify;
}

function PeerList(props: ListProps) {
  const { students } = props;
  const [open, setOpen] = useState<{ name: string; mode: Mode } | null>(null);
  const groups = [...new Set(students.map((s) => s.group))];
  return (
    <div class="adp-list">
      <p class="ads-text">系統成績＝組員給的三項平均 × 10 ＋ 50，全拿 5 分是 100，全拿 1 分是 60</p>
      <div class="adp-row adp-cols" aria-hidden="true">
        <span>學生</span>
        <span>狀態</span>
        <span>評了他</span>
        {PEER_ITEMS.map((it) => (
          <span key={it.label}>{it.label}</span>
        ))}
        <span>自評</span>
        <span>系統成績</span>
        <span>採用成績</span>
        <span />
      </div>
      {groups.map((g, i) => {
        const mates = students.filter((s) => s.group === g);
        return (
          <section key={g} class="adp-group" aria-label={g}>
            <h2 class="adp-group-head">
              <GroupName id={g} index={i} />
              <span class="adp-group-n">
                {mates.filter((s) => s.submittedAt !== null && !props.partial.has(s.name)).length} / {mates.length} 人送出
              </span>
            </h2>
            <ul class="adp-students">
              {mates.map((s) => (
                <StudentRow
                  key={s.name}
                  {...props}
                  s={s}
                  mode={open?.name === s.name ? open.mode : null}
                  setMode={(mode) => setOpen(mode === null ? null : { name: s.name, mode })}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function StudentRow({ pw, c, peer, s, partial, raw, loadRaw, setPeer, notify, mode, setMode }: ListProps & { s: AdminPeerStudent; mode: Mode | null; setMode: (m: Mode | null) => void }) {
  const [busy, setBusy] = useState(false);
  const final = s.adjusted ?? s.score;
  const extended = isExtended(peer, s);

  async function run(fn: string, args: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      setPeer(await rpc<AdminPeer>(fn, { pw, course: c, name: s.name, ...args }));
      notify(done);
      setMode(null);
      // 面板收起來了：焦點回到打開它的按鈕，不用從頁首重走
      trigger.current?.focus();
    } catch (err) {
      notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const trigger = useRef<HTMLElement | null>(null);
  const toggle = (m: Mode) => setMode(mode === m ? null : m);
  const acts: { mode: Mode; label: string; off?: boolean }[] = [
    { mode: 'raw', label: '看內容', off: s.submittedAt === null },
    { mode: 'extend', label: '延長' },
    { mode: 'adjust', label: '調整成績' },
  ];

  return (
    <li class={mode ? 'adp-open' : ''}>
      <div class="adp-row">
        <strong class="adp-name">{s.name}</strong>
        <div class="adp-status">
          {s.submittedAt !== null ? (
            <>
              {partial.has(s.name) ? <span class="ads-tag adp-tag-none">要補填</span> : <span class="ads-tag ads-tag-ink">已送出</span>}
              <small>{taipeiDateTime(s.submittedAt)}</small>
            </>
          ) : s.draftAt !== null ? (
            <>
              <span class="ads-tag adp-tag-draft">草稿</span>
              <small>{taipeiDateTime(s.draftAt)}</small>
            </>
          ) : (
            <span class="ads-tag adp-tag-none">沒填</span>
          )}
          {extended && <small class="adp-ext">延長到 {deadlineText(s.extendUntil as number)}</small>}
        </div>
        <Val k="評了他" cls="adp-v-raters">
          {s.raters} / {s.mates} 人
        </Val>
        {PEER_ITEMS.map((it, i) => (
          <Val key={it.label} k={it.label}>
            {s.peer ? scoreText(s.peer[i]) : '—'}
          </Val>
        ))}
        <Val k="自評">{s.self ? s.self.join('・') : '—'}</Val>
        <Val k="系統成績">{scoreText(s.score, '—')}</Val>
        <Val k="採用成績" cls="adp-v-final">
          <strong>{scoreText(final, '—')}</strong>
          {s.adjusted !== null && <span class="ads-tag adp-tag-adj">調整過</span>}
        </Val>
        <div class="adp-acts">
          {acts.map((a) => (
            <button
              key={a.mode}
              type="button"
              class={`btn ads-btn adp-act${mode === a.mode ? ' on' : ''}`}
              disabled={a.off}
              aria-expanded={mode === a.mode}
              aria-label={`${a.label}：${s.name}`}
              onClick={(e) => {
                trigger.current = e.currentTarget as HTMLElement;
                toggle(a.mode);
              }}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>
      {s.adjusted !== null && (
        <p class="adp-reason">
          調整原因：{s.reason}（系統成績 {scoreText(s.score, '還沒有')}）
        </p>
      )}
      {mode === 'extend' && <ExtendForm peer={peer} s={s} busy={busy} onSave={(until, done) => void run('lab_admin_peer_extend', { until }, done)} />}
      {mode === 'adjust' && <AdjustForm s={s} counted={c === 'thu'} busy={busy} onSave={(score, reason, done) => void run('lab_admin_peer_adjust', { score, reason }, done)} />}
      {mode === 'raw' && <RawView c={c} s={s} raw={raw} loadRaw={loadRaw} />}
    </li>
  );
}

/** 寬螢幕上面有欄名，這裡的欄名只給報讀軟體；窄螢幕直接顯示在數字上面 */
function Val({ k, cls, children }: { k: string; cls?: string; children: ComponentChildren }) {
  return (
    <div class={`adp-val${cls ? ` ${cls}` : ''}`}>
      <span class="adp-k">{k}</span>
      <span class="adp-v">{children}</span>
    </div>
  );
}

// ---------- 延長 ----------

function ExtendForm({ peer, s, busy, onSave }: { peer: AdminPeer; s: AdminPeerStudent; busy: boolean; onSave: (until: number | null, done: string) => void }) {
  const cur = deadlineOf(peer, s);
  // 已經過了截止時間：從現在開始算一天
  const plusDay = Math.max(cur, Math.ceil(peer.now / 60_000) * 60_000) + DAY_MS;
  const [value, setValue] = useState(() => toLocalInput(shown(plusDay)));
  const [error, setError] = useState<string | null>(null);
  const done = (t: number) => `${s.name}可以填到 ${deadlineText(t)}`;
  function save(e: Event) {
    e.preventDefault();
    const t = fromLocalInput(value);
    if (!Number.isFinite(t) || t > MAX_TIME) return setError('請選日期和時間');
    if (t <= peer.now) return setError('要選還沒到的時間');
    if (t <= peer.closeAt) return setError(`要晚於大家的截止時間（${deadlineText(peer.closeAt)}）`);
    setError(null);
    onSave(t, done(t));
  }
  return (
    <form class="adp-panel" onSubmit={save} noValidate>
      <p class="ads-text">
        <strong>{s.name}</strong> 現在{cur > peer.now ? '可以填到' : '已在'} {deadlineText(cur)}
        {cur > peer.now ? '' : ' 截止'}
      </p>
      <div class="adp-form">
        <button type="button" class="btn ads-btn ads-ink" disabled={busy} onClick={() => onSave(plusDay, done(plusDay))}>
          延長一天
        </button>
        <label class="adj-field">
          <span>或選日期時間</span>
          <input class="text-input" type="datetime-local" value={value} aria-invalid={error !== null} onInput={(e) => setValue((e.target as HTMLInputElement).value)} />
        </label>
        <button type="submit" class="btn ads-btn" disabled={busy || !value}>
          延長到這個時間
        </button>
        {isExtended(peer, s) && (
          <button type="button" class="btn ads-btn" disabled={busy} onClick={() => onSave(null, `已取消${s.name}的延長`)}>
            取消延長
          </button>
        )}
      </div>
      {error && (
        <p class="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

// ---------- 調整成績 ----------

function AdjustForm({ s, counted, busy, onSave }: { s: AdminPeerStudent; counted: boolean; busy: boolean; onSave: (score: number | null, reason: string | null, done: string) => void }) {
  const [score, setScore] = useState(s.adjusted === null ? '' : String(s.adjusted));
  const [reason, setReason] = useState(s.reason ?? '');
  const [error, setError] = useState<string | null>(null);
  function save(e: Event) {
    e.preventDefault();
    const text = score.normalize('NFKC').trim();
    const n = Number(text);
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(text) || n > 100) return setError('分數要在 0 到 100 之間，最多兩位小數');
    if (!reason.trim()) return setError('請寫調整的原因');
    setError(null);
    onSave(n, reason.trim(), `${s.name}的互評成績改成 ${scoreText(n)}`);
  }
  return (
    <form class="adp-panel" onSubmit={save} noValidate>
      <p class="ads-text">
        系統成績 <strong>{scoreText(s.score, '還沒有（沒有組員評他）')}</strong>，調整後系統成績還是會留著
        {counted ? '' : '。這堂課的互評不計分'}
      </p>
      <div class="adp-form">
        <label class="adj-field adp-f-score">
          <span>調整後的分數</span>
          <input class="text-input" inputMode="decimal" value={score} maxLength={6} autocomplete="off" onInput={(e) => setScore((e.target as HTMLInputElement).value)} />
        </label>
        <label class="adj-field adp-f-reason">
          <span>原因</span>
          <input class="text-input" value={reason} maxLength={200} autocomplete="off" onInput={(e) => setReason((e.target as HTMLInputElement).value)} />
        </label>
        <button type="submit" class="btn ads-btn ads-ink" disabled={busy}>
          儲存
        </button>
        {s.adjusted !== null && (
          <button type="button" class="btn ads-btn" disabled={busy} onClick={() => onSave(null, null, `${s.name}的成績已還原成系統成績`)}>
            還原成系統成績
          </button>
        )}
      </div>
      {error && (
        <p class="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

// ---------- 看原始內容 ----------

function RawView({ c, s, raw, loadRaw }: { c: CourseId; s: AdminPeerStudent; raw: PeerRawForm[] | null; loadRaw: (c: CourseId) => Promise<void> }) {
  const form = raw?.find((f) => f.rater === s.name) ?? null;
  // 整堂只抓一次；他後來又重新送出過才再抓
  const fresh = form !== null && form.submittedAt === s.submittedAt;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(!fresh);

  async function load() {
    setBusy(true);
    setError(null);
    try {
      await loadRaw(c);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!fresh) void load();
  }, [s.submittedAt]);

  if (error) {
    return (
      <div class="adp-panel">
        <p class="form-error" role="alert">
          {error}
        </p>
        <button type="button" class="btn ads-btn" disabled={busy} onClick={() => void load()}>
          再試一次
        </button>
      </div>
    );
  }
  if (!form) {
    return (
      <div class="adp-panel">
        <p class="ads-text" role="status">
          {busy ? '載入中…' : '找不到他送出的內容'}
        </p>
      </div>
    );
  }
  return (
    <div class="adp-panel adp-raw">
      <p class="ads-text">
        <strong>{s.name}</strong> 寫的內容，{taipeiDateTime(form.submittedAt)} 送出。只有助教看得到是誰寫的
      </p>
      <dl class="adp-answers">
        <div>
          <dt>{PEER_ROLE_Q}</dt>
          <dd>{form.role}</dd>
        </div>
        <div>
          <dt>{PEER_THANKS_Q}</dt>
          <dd>{form.thanks}</dd>
        </div>
      </dl>
      <ul class="adp-targets">
        {form.items.map((it) => (
          <li key={it.target}>
            <strong>{it.self ? '自己' : it.target}</strong>
            <span class="adp-target-scores">
              {PEER_ITEMS.map((p, i) => (
                <span key={p.label}>
                  {p.label} <b>{it.scores[i]}</b>
                </span>
              ))}
            </span>
            {it.note && <p>{it.note}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}
