// 管理員：切換場次、開盤／暗盤／封盤、看誰還沒投完、匯入名單、重置（彩排用）。
import { useEffect, useRef, useState } from 'preact/hooks';
import { countdown, wan } from '../../shared/format.ts';
import { COURSE_CSV_LABEL, parseRosterCsv, rosterToCsv, splitGroupLabel } from '../../shared/roster.ts';
import {
  COURSE_IDS,
  courseLabel,
  type AdminOverview,
  type AttendancePreview,
  type CourseId,
  type PublicCourse,
  type Results,
  type RosterPreview,
} from '../../shared/types.ts';
import { resultsCsv } from '../../shared/csv.ts';
import { parseAttendanceCsv } from '../../shared/attendance.ts';
import { AccountsCard, AngelCard, GroupsCard, PresentCard, SlidesCard, StageCard } from './AdminEvent.tsx';
import { ApiError, rpc, storageGet, storageSet, useLive, useNow } from '../api.ts';
import { Card, ConnectionDot, Eyebrow, Logo, PhaseBadge, THEME, useToast } from '../ui/common.tsx';

const PW_KEY = 'invest.admin';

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
  async function submit(e: Event) {
    e.preventDefault();
    try {
      await rpc('invest_admin_check', { pw: value });
      onOk(value);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <div class="admin admin-login">
      <header class="admin-header">
        <Logo tone="white" size={36} />
      </header>
      <form class="card login-card" onSubmit={submit}>
        <Eyebrow>Admin · 管理員</Eyebrow>
        <h1 class="card-title">管理員登入</h1>
        <input
          class="text-input"
          type="password"
          value={value}
          onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          placeholder="管理員密碼"
          autocomplete="current-password"
          autoFocus
        />
        {error && <p class="form-error">{error}</p>}
        <button class="btn btn-primary btn-block" type="submit" disabled={!value}>
          登入
        </button>
      </form>
    </div>
  );
}

async function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function AdminPanel({ pw, onLogout }: { pw: string; onLogout: () => void }) {
  const live = useLive({ intervalMs: 2000 });
  const now = useNow(live.offset, 250);
  const toast = useToast();
  const [ov, setOv] = useState<AdminOverview | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 上一次抓管理員資料失敗：下面的計時器會一直重試，直到成功（不用等公開狀態變動）
  const stale = useRef(true);

  async function refresh() {
    try {
      setOv(await rpc<AdminOverview>('invest_admin_overview', { pw }));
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
        <div class="loading">{loadError ? `${loadError}（自動重試中…）` : '載入中…'}</div>
      </div>
    );
  }

  const pub = live.pub;
  const course = pub.active;
  const pc = pub.courses[course];
  const darkMin = Math.round(pub.darkMs / 60_000);
  const darkLabel = pub.darkMs % 60_000 === 0 ? `${darkMin} 分鐘` : `${Math.round(pub.darkMs / 1000)} 秒`;

  function switchCourse(c: CourseId) {
    if (c === course) return;
    const cur = pub.courses[course];
    if ((cur.phase === 'open' || cur.phase === 'dark') && !confirm(`${courseLabel(course)}進行中，切到${courseLabel(c)}？`)) return;
    void act('invest_admin_set_active', { course: c }, `已切換到${courseLabel(c)}`);
  }

  const reopenTo = ov.courses[course].reopenTo;
  const reopenLeft = ov.courses[course].reopenDarkLeftMs;
  const reopenLabel = reopenTo === 'dark' && reopenLeft ? `暗盤（剩 ${countdown(reopenLeft)}）` : '開盤中';

  function phase(action: 'open' | 'dark' | 'close' | 'reopen') {
    const msg = {
      open: `${courseLabel(course)}開盤？`,
      dark: `進入暗盤？${darkLabel}後自動封盤`,
      close: `立即封盤${courseLabel(course)}？`,
      reopen: `取消封盤，回到${reopenLabel}？投資保留`,
    }[action];
    if (!confirm(msg)) return;
    void act(
      'invest_admin_phase',
      { course, action },
      { open: '已開盤', dark: '已進入暗盤', close: '已封盤', reopen: `已回到${reopenLabel}` }[action],
    );
  }

  function reset() {
    const typed = prompt(`重置${courseLabel(course)}：清除投資與結果，名單保留。\n輸入「重置」確認：`);
    if (typed !== '重置') return;
    void act('invest_admin_reset', { course }, '已重置');
  }

  async function downloadResults() {
    try {
      const results = await rpc<Results>('invest_admin_results', { pw, course });
      const blob = new Blob([resultsCsv(course, results)], { type: 'text/csv;charset=utf-8' });
      await downloadBlob(blob, `投資結果-${COURSE_CSV_LABEL[course]}.csv`);
    } catch (err) {
      toast.show((err as Error).message, 'error');
    }
  }

  const students = ov.courses[course].students;
  const pending = students.filter((s) => s.remaining > 0).sort((a, b) => b.remaining - a.remaining || a.name.localeCompare(b.name, 'zh-Hant'));
  const notJoined = students.filter((s) => !s.joined);

  return (
    <div class="admin">
      <header class="admin-header">
        <div class="admin-brand">
          <Logo tone="white" size={36} />
          <h1>Admin · 管理員</h1>
          <span class="admin-theme">期末提報「{THEME}」</span>
        </div>
        <nav class="admin-links">
          <a href="../" target="_blank" rel="noreferrer">
            學生端 →
          </a>
          <a href="../screen/" target="_blank" rel="noreferrer">
            大螢幕 →
          </a>
          <ConnectionDot connected={live.connected} />
          <button class="link-btn" onClick={onLogout}>
            登出
          </button>
        </nav>
      </header>

      <StageCard ov={ov} act={act} busy={busy} />
      <AngelCard ov={ov} act={act} busy={busy} />

      <Card>
        <h2 class="card-title">
          <Eyebrow>Session · 目前場次</Eyebrow>
        </h2>
        <p class="muted">手機與大螢幕顯示這一場</p>
        <div class="course-switch">
          {COURSE_IDS.map((c) => (
            <button key={c} class={`course-btn${c === course ? ' course-on' : ''}`} disabled={busy} onClick={() => switchCourse(c)} aria-pressed={c === course}>
              <span class="course-name">{courseLabel(c)}</span>
              <PhaseBadge phase={pub.courses[c].phase} />
              <span class="muted">
                {pub.courses[c].students} 人 · {pub.courses[c].groups.length} 組
              </span>
            </button>
          ))}
        </div>
      </Card>

      <Card class="control-card">
        <Eyebrow>Market Control · 盤況控制</Eyebrow>
        <h2 class="card-title">盤況控制：{courseLabel(course)}</h2>
        <div class="control-status">
          <PhaseBadge phase={pc.phase} remainingMs={pc.darkEndsAt ? pc.darkEndsAt - now : undefined} />
          {pc.phase === 'dark' && pc.darkEndsAt && <span class="big-countdown">{countdown(pc.darkEndsAt - now)}</span>}
        </div>
        <div class="control-buttons">
          <button class="btn btn-accent btn-lg" disabled={busy || pc.phase !== 'pending'} onClick={() => phase('open')}>
            開盤
          </button>
          <button class="btn btn-solid btn-lg" disabled={busy || pc.phase !== 'open'} onClick={() => phase('dark')}>
            進入暗盤 · {darkLabel}
          </button>
          <button class="btn btn-danger btn-lg" disabled={busy || (pc.phase !== 'open' && pc.phase !== 'dark')} onClick={() => phase('close')}>
            立即封盤
          </button>
          <button class="btn btn-outline btn-lg" disabled={busy || pc.phase !== 'closed'} onClick={() => phase('reopen')}>
            取消封盤
          </button>
        </div>
        {pc.phase === 'closed' && (
          <div class="control-results">
            <ResultSummary pc={pc} />
            <button class="btn" onClick={downloadResults}>
              下載結果 CSV
            </button>
          </div>
        )}
      </Card>

      <PresentCard pc={pc} now={now} act={act} busy={busy} />

      <Card>
        <h2 class="card-title">
          <Eyebrow>Participation · 參與狀況</Eyebrow>
        </h2>
        <div class="stat-row">
          <div class="stat">
            <div class="stat-label">名單</div>
            <div class="stat-value">{students.length}</div>
          </div>
          <div class="stat">
            <div class="stat-label">已登入</div>
            <div class="stat-value">{students.length - notJoined.length}</div>
          </div>
          <div class="stat">
            <div class="stat-label">已投完</div>
            <div class="stat-value">{students.length - pending.length}</div>
          </div>
        </div>
        {pending.length > 0 && (
          <>
            <h3 class="sub-title">還沒投完（未登入者不倒扣）</h3>
            <table class="data-table">
              <thead>
                <tr>
                  <th>姓名</th>
                  <th>組別</th>
                  <th class="num">剩餘</th>
                  <th>登入</th>
                </tr>
              </thead>
              <tbody>
                {pending.map((s) => (
                  <tr key={s.name}>
                    <td>{s.name}</td>
                    <td>{splitGroupLabel(s.group).short}</td>
                    <td class="num">{wan(s.remaining)} 萬</td>
                    <td>{s.joined ? '已登入' : <span class="muted">未登入</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Card>

      <RosterCard ov={ov} pw={pw} onApplied={(next) => setOv(next)} notify={toast.show} />

      <GroupsCard ov={ov} act={act} busy={busy} notify={toast.show} />

      <AccountsCard ov={ov} pw={pw} onChanged={refresh} notify={toast.show} />

      <SlidesCard ov={ov} act={act} busy={busy} notify={toast.show} />

      <BoardCard ov={ov} pw={pw} onChanged={(next) => setOv(next)} notify={toast.show} />

      <Card class="danger-card">
        <h2 class="card-title">
          <Eyebrow>Rehearsal · 彩排工具</Eyebrow>
        </h2>
        <p class="muted">清除投資與結果，名單保留</p>
        <button class="btn btn-danger" disabled={busy} onClick={reset}>
          重置{courseLabel(course)}資料
        </button>
      </Card>
      {toast.node}
    </div>
  );
}

function ResultSummary({ pc }: { pc: PublicCourse }) {
  const r = pc.results;
  if (!r) return null;
  const rocket = r.rocket.map((g) => splitGroupLabel(g).short).join('、');
  const gods = r.stockGods;
  return (
    <div class="result-summary">
      <div>
        一飛沖天獎：<strong>{rocket}</strong>
      </div>
      <div>
        股神獎：
        <strong>{gods.length ? gods.map((i) => `${i.name}（${wan(i.payout)} 萬）`).join('、') : '沒有人投資'}</strong>
      </div>
    </div>
  );
}

function RosterCard({
  ov,
  pw,
  onApplied,
  notify,
}: {
  ov: AdminOverview;
  pw: string;
  onApplied: (ov: AdminOverview) => void;
  notify: (text: string, tone?: 'info' | 'error') => void;
}) {
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState<RosterPreview | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    // 清掉選取，同一個檔案改完再選一次也會重新讀
    input.value = '';
    if (!file) return;
    setCsv(await file.text());
    setPreview(null);
  }

  /** CSV 在瀏覽器解析，再交給資料庫驗證（apply = true 才寫入） */
  async function sendRoster(apply: boolean): Promise<RosterPreview> {
    const parsed = parseRosterCsv(csv);
    if (parsed.errors.length) {
      return { ok: false, applied: false, errors: parsed.errors, entries: [], courses: [], summary: [], dropped: [] };
    }
    return rpc<RosterPreview>('invest_admin_roster', { pw, entries: parsed.entries, apply });
  }

  async function doPreview() {
    setBusy(true);
    try {
      setPreview(await sendRoster(false));
    } catch (err) {
      notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!preview?.ok) return;
    const label = preview.courses.map((c) => COURSE_CSV_LABEL[c]).join('、');
    if (!confirm(`用這份 CSV 取代${label}的名單？`)) return;
    setBusy(true);
    try {
      const result = await sendRoster(true);
      if (!result.applied) {
        setPreview(result);
        return;
      }
      onApplied(await rpc<AdminOverview>('invest_admin_overview', { pw }));
      notify('名單已匯入');
      setCsv('');
      setPreview(null);
    } catch (err) {
      notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  function exportCsv() {
    void downloadBlob(new Blob(['﻿' + rosterToCsv(ov.roster)], { type: 'text/csv;charset=utf-8' }), '名單.csv');
  }

  return (
    <Card>
      <h2 class="card-title">
          <Eyebrow>Roster · 名單</Eyebrow>
        </h2>
      <div class="roster-courses">
        {COURSE_IDS.map((c) => (
          <details key={c} class="roster-course">
            <summary>
              {courseLabel(c)}：{ov.courses[c].students.length} 人、{ov.courses[c].groups.length} 組
            </summary>
            {ov.courses[c].groups.map((g) => (
              <div key={g} class="roster-group">
                <strong>{g}</strong>
                <span>
                  {ov.courses[c].students
                    .filter((s) => s.group === g)
                    .map((s) => s.name)
                    .join('、')}
                </span>
              </div>
            ))}
          </details>
        ))}
      </div>
      <button class="btn" onClick={exportCsv}>
        下載目前名單 CSV
      </button>

      <h3 class="sub-title">匯入名單</h3>
      <p class="muted">
        每行「姓名, 課堂, 組別」，課堂填週三或週四
      </p>
      <input type="file" accept=".csv,text/csv,text/plain" onChange={loadFile} />
      <textarea
        class="text-area"
        rows={6}
        value={csv}
        placeholder={'姓名,課堂,組別\n王小明,週三,第1組\n王小明,週四,第3組'}
        onInput={(e) => {
          setCsv((e.target as HTMLTextAreaElement).value);
          setPreview(null);
        }}
      />
      <div class="btn-row">
        <button class="btn" disabled={busy || !csv.trim()} onClick={doPreview}>
          預覽
        </button>
        <button class="btn btn-primary" disabled={busy || !preview?.ok} onClick={apply}>
          確認匯入
        </button>
      </div>
      {preview && (
        <div class="preview">
          {preview.errors.length > 0 && (
            <ul class="form-error">
              {preview.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          {preview.summary.map((s) => (
            <div key={s.course}>
              <strong>{courseLabel(s.course)}</strong>：{s.students} 人 ·{' '}
              {s.groups.map((g) => `${splitGroupLabel(g.group).short} ${g.count} 人`).join('、')}
            </div>
          ))}
          {preview.dropped.length > 0 && (
            <ul class="warn-list">
              {preview.dropped.map((d, i) => (
                <li key={i}>
                  {d.name}（{COURSE_CSV_LABEL[d.course]}）：{d.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}

/** 登入動畫的「出席率行情看板」：匯入出席紀錄、開關 */
function BoardCard({
  ov,
  pw,
  onChanged,
  notify,
}: {
  ov: AdminOverview;
  pw: string;
  onChanged: (ov: AdminOverview) => void;
  notify: (text: string, tone?: 'info' | 'error') => void;
}) {
  const [csv, setCsv] = useState('');
  const [preview, setPreview] = useState<AttendancePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const board = ov.board;

  async function reload() {
    onChanged(await rpc<AdminOverview>('invest_admin_overview', { pw }));
  }

  async function send(apply: boolean, clear = false): Promise<AttendancePreview> {
    if (clear) return rpc<AttendancePreview>('invest_admin_attendance', { pw, entries: [], apply: true });
    const parsed = parseAttendanceCsv(csv);
    if (parsed.errors.length) {
      return { ok: false, applied: false, errors: parsed.errors, records: 0, summary: [], unmatched: [] };
    }
    return rpc<AttendancePreview>('invest_admin_attendance', { pw, entries: parsed.entries, apply });
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function loadFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    // 清掉選取，同一個檔案改完再選一次也會重新讀
    input.value = '';
    if (!file) return;
    setCsv(await file.text());
    setPreview(null);
  }

  return (
    <Card>
      <h2 class="card-title">
        <Eyebrow>Attendance Board · 出席率看板（登入動畫）</Eyebrow>
      </h2>
      <p class="muted">
        登入前播放出席率看板。<strong>會公開姓名與出席率</strong>
      </p>
      <div class="stat-row">
        {COURSE_IDS.map((c) => (
          <div class="stat" key={c}>
            <div class="stat-label">{courseLabel(c)}</div>
            <div class="stat-value">{board[c].students}</div>
            <div class="muted">位學生 · {board[c].weeks} 週紀錄</div>
          </div>
        ))}
        <div class="stat">
          <div class="stat-label">登入動畫</div>
          <div class="stat-value">{board.visible ? 'ON' : 'OFF'}</div>
          <div class="muted">{board.visible ? '顯示姓名與出席率' : '只播標題'}</div>
        </div>
      </div>
      <div class="btn-row">
        <button
          class={`btn ${board.visible ? 'btn-outline' : 'btn-accent'}`}
          disabled={busy}
          onClick={() =>
            run(async () => {
              await rpc('invest_admin_board', { pw, visible: !board.visible });
              await reload();
              notify(board.visible ? '已關閉出席率看板' : '已開啟出席率看板');
            })
          }
        >
          {board.visible ? '關閉看板' : '開啟看板'}
        </button>
        <a class="btn" href="../?intro=1" target="_blank" rel="noopener">
          預覽登入動畫
        </a>
      </div>

      <h3 class="sub-title">匯入出席紀錄</h3>
      <p class="muted">
        Notion 出勤 CSV，或「課堂, 姓名, 週次, 狀態（參遲假缺）」
      </p>
      <input type="file" accept=".csv,text/csv,text/plain" onChange={loadFile} />
      <textarea
        class="text-area"
        rows={5}
        value={csv}
        placeholder={'課堂,姓名,週次,狀態\nVSAI,王小明,2,參\n跨域,王小明,2,遲'}
        onInput={(e) => {
          setCsv((e.target as HTMLTextAreaElement).value);
          setPreview(null);
        }}
      />
      <div class="btn-row">
        <button class="btn" disabled={busy || !csv.trim()} onClick={() => run(async () => setPreview(await send(false)))}>
          預覽
        </button>
        <button
          class="btn btn-primary"
          disabled={busy || !preview?.ok}
          onClick={() =>
            run(async () => {
              if (!confirm('用這份紀錄取代全部出席資料？')) return;
              const result = await send(true);
              setPreview(result.applied ? null : result);
              if (result.applied) {
                setCsv('');
                await reload();
                notify(`已匯入 ${result.records} 筆出席紀錄`);
              }
            })
          }
        >
          確認匯入
        </button>
        <button
          class="btn btn-danger"
          disabled={busy || (board.wed.students === 0 && board.thu.students === 0)}
          onClick={() =>
            run(async () => {
              if (!confirm('清除全部出席紀錄？')) return;
              await send(true, true);
              await reload();
              notify('已清除出席紀錄');
            })
          }
        >
          清除出席紀錄
        </button>
      </div>
      {preview && (
        <div class="preview">
          {preview.errors.length > 0 && (
            <ul class="form-error">
              {preview.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          {preview.ok && <div>共 {preview.records} 筆可匯入</div>}
          {preview.summary.map((s) => (
            <div key={s.course}>
              <strong>{courseLabel(s.course)}</strong>：{s.students} 位學生、{s.weeks} 週
            </div>
          ))}
          {preview.unmatched.length > 0 && (
            <div class="warn-list">
              名單上找不到、不會匯入：{preview.unmatched.map((u) => `${u.name}（${COURSE_CSV_LABEL[u.course]}）`).join('、')}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
