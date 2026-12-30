// 管理員 ① 事前準備：最上面是準備檢查清單，下面照準備的先後排列。
import { useEffect, useState } from 'preact/hooks';
import { COURSE_CSV_LABEL, parseRosterCsv, rosterToCsv, splitGroupLabel } from '../../shared/roster.ts';
import { COURSE_IDS, courseLabel, type AdminOverview, type AttendancePreview, type CourseId, type RosterPreview } from '../../shared/types.ts';
import { parseAttendanceCsv } from '../../shared/attendance.ts';
import { rpc } from '../api.ts';
import { Card, Eyebrow, pad2, seriesColor } from '../ui/common.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import type { AdminCtx } from './AdminLive.tsx';

export async function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- 準備檢查清單 ----------

interface CheckItem {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
}

export function Checklist({ ctx }: { ctx: AdminCtx }) {
  const { ov, pub } = ctx;
  const courses = COURSE_IDS.filter((c) => ov.courses[c].groups.length > 0);
  const students = ov.accounts.filter((a) => a.role === 'student');
  const noPw = students.filter((a) => !a.hasPassword).length;
  const mentors = ov.accounts.filter((a) => a.role === 'mentor').length;
  const info = COURSE_IDS.flatMap((c) => ov.groupInfo[c]);
  const covers = info.filter((g) => g.coverVer !== null).length;
  const slogans = info.filter((g) => g.slogan.trim()).length;
  const clean = COURSE_IDS.every((c) => pub.courses[c].phase === 'pending' && Object.keys(pub.courses[c].presented).length === 0);
  const items: CheckItem[] = [
    {
      id: 'prep-roster',
      label: '名單',
      ok: COURSE_IDS.every((c) => ov.courses[c].groups.length >= 2),
      detail: COURSE_IDS.map((c) => `${COURSE_CSV_LABEL[c]} ${ov.courses[c].students.length} 人 ${ov.courses[c].groups.length} 組`).join('｜'),
    },
    {
      id: 'prep-accounts',
      label: '帳號密碼',
      ok: students.length > 0 && noPw === 0,
      detail: `學生 ${students.length - noPw}/${students.length} 已設密碼｜業師 ${mentors} 位`,
    },
    {
      id: 'prep-order',
      label: '發表順序',
      ok: courses.length > 0 && courses.every((c) => ov.courses[c].orderSet),
      detail: COURSE_IDS.map((c) => `${COURSE_CSV_LABEL[c]} ${ov.courses[c].orderSet ? '已設定' : '未設定'}`).join('｜'),
    },
    {
      id: 'prep-groups',
      label: '各組作品',
      ok: info.length > 0 && covers === info.length && slogans === info.length,
      detail: `封面 ${covers}/${info.length}｜slogan ${slogans}/${info.length}`,
    },
    {
      id: 'prep-board',
      label: '出席率看板',
      ok: !ov.board.visible || ov.board.wed.weeks + ov.board.thu.weeks > 0,
      detail: ov.board.visible ? `開啟｜${ov.board.wed.students + ov.board.thu.students} 筆學生紀錄` : '關閉',
    },
    {
      id: 'prep-slides',
      label: '業師總結投影片',
      ok: ov.slides.length > 0,
      detail: `${ov.slides.length} 頁`,
    },
    {
      id: 'prep-reset',
      label: '彩排資料已清除',
      ok: clean && ov.stage.mode === 'market',
      detail: clean ? (ov.stage.mode === 'market' ? '兩場都是未開盤' : '大螢幕還在頒獎／總結畫面') : '有場次已開盤或已計時',
    },
  ];
  const done = items.filter((i) => i.ok).length;
  return (
    <section class="checklist" aria-label="準備檢查清單">
      <div class="checklist-head">
        <h2 class="live-h">準備檢查</h2>
        <span class={done === items.length ? 'check-all' : 'muted'}>
          {done} / {items.length} 完成
        </span>
      </div>
      <ol class="checklist-items">
        {items.map((it, i) => (
          <li key={it.id}>
            <a href={`#${it.id}`} class={`check ${it.ok ? 'check-ok' : 'check-todo'}`}>
              <span class="check-mark" aria-hidden="true">
                {it.ok ? '✓' : '!'}
              </span>
              <span class="check-num">{pad2(i + 1)}</span>
              <span class="check-label">{it.label}</span>
              <span class="check-detail">{it.detail}</span>
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ---------- 發表順序（1/7 抽籤結果） ----------

export function OrderCard({ ctx }: { ctx: AdminCtx }) {
  const courses = COURSE_IDS.filter((c) => ctx.ov.courses[c].groups.length > 0);
  return (
    <Card id="prep-order">
      <h2 class="card-title">
        <Eyebrow>03 · 發表順序</Eyebrow>
      </h2>
      <p class="muted">照抽籤結果，從第一個上台的組開始依序點選。當天「下一組上台」會照這個順序。</p>
      <div class="order-courses">
        {courses.map((c) => (
          <OrderPicker key={c} ctx={ctx} c={c} />
        ))}
        {courses.length === 0 && <p class="muted">先匯入名單</p>}
      </div>
    </Card>
  );
}

function OrderPicker({ ctx, c }: { ctx: AdminCtx; c: CourseId }) {
  const { ov, act, busy, ask } = ctx;
  const groups = ov.courses[c].groups;
  const saved = ov.courses[c].orderSet ? ov.courses[c].order : [];
  const sig = JSON.stringify(saved);
  const [draft, setDraft] = useState<string[]>(saved);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setDraft(saved);
  }, [sig]);
  const pool = groups.filter((g) => !draft.includes(g));
  const complete = draft.length === groups.length;
  const started = Object.keys(ctx.pub.courses[c].presented).length > 0;

  function pick(g: string) {
    setDraft((d) => [...d, g]);
    setDirty(true);
  }
  function unpick(g: string) {
    setDraft((d) => d.filter((x) => x !== g));
    setDirty(true);
  }
  async function save() {
    if (await act('lab_admin_order', { course: c, groups: draft }, `${courseLabel(c)}發表順序已儲存`)) setDirty(false);
  }
  async function clear() {
    if (!(await ask({ title: `清除${courseLabel(c)}的發表順序？`, body: '當天會改成照組號順序上台。', ok: '清除' }))) return;
    if (await act('lab_admin_order', { course: c, groups: [] }, `${courseLabel(c)}：改回組號順序`)) {
      setDraft([]);
      setDirty(false);
    }
  }

  return (
    <div class="order-course">
      <div class="order-head">
        <strong>{courseLabel(c)}</strong>
        <span class={ov.courses[c].orderSet && !dirty ? 'order-saved' : 'muted'}>
          {dirty ? '未儲存' : ov.courses[c].orderSet ? '已設定' : '未設定（照組號）'}
        </span>
      </div>
      <ol class="order-list">
        {draft.map((g, i) => (
          <li key={g}>
            <button type="button" class="order-slot filled" onClick={() => unpick(g)} title="點一下移除">
              <span class="order-num">{pad2(i + 1)}</span>
              <span class="swatch" style={{ background: seriesColor(groups.indexOf(g)) }} aria-hidden="true" />
              <span class="order-name">{splitGroupLabel(g).short}</span>
              <span class="order-nick">{splitGroupLabel(g).nick}</span>
              <span class="order-x" aria-label="移除">
                ✕
              </span>
            </button>
          </li>
        ))}
        {pool.length > 0 && (
          <li>
            <div class="order-slot empty">
              <span class="order-num">{pad2(draft.length + 1)}</span>
              <span class="muted">點下面的組別 ↓</span>
            </div>
          </li>
        )}
      </ol>
      {pool.length > 0 && (
        <div class="order-pool">
          {pool.map((g) => (
            <button key={g} type="button" class="order-pick" onClick={() => pick(g)}>
              <span class="swatch" style={{ background: seriesColor(groups.indexOf(g)) }} aria-hidden="true" />
              {splitGroupLabel(g).short}
            </button>
          ))}
        </div>
      )}
      <div class="btn-row">
        <button class="btn btn-primary" disabled={busy || !complete || !dirty} onClick={save}>
          {complete ? '儲存順序' : `還有 ${pool.length} 組`}
        </button>
        <button
          class="btn"
          disabled={draft.length === 0}
          onClick={() => {
            setDraft([]);
            setDirty(true);
          }}
        >
          重排
        </button>
        {ov.courses[c].orderSet && (
          <button class="btn btn-outline" disabled={busy} onClick={clear}>
            改回組號順序
          </button>
        )}
      </div>
      {started && <p class="muted">這一場已經有組上台過：改順序只影響之後的「下一組」。</p>}
    </div>
  );
}

// ---------- 彩排與重置 ----------

export function ResetCard({ ctx }: { ctx: AdminCtx }) {
  const { ov, busy, act, ask } = ctx;
  async function resetOne(c: CourseId) {
    const ok = await ask({
      title: `只重置${courseLabel(c)}？`,
      body: '清除這一場的投資、走勢、結果和出席紀錄。名單、發表順序、業師分數、學生互評都保留。',
      ok: `重置${courseLabel(c)}`,
      tone: 'danger',
    });
    if (!ok) return;
    await act('lab_admin_reset', { course: c }, `已重置${courseLabel(c)}`);
  }
  async function resetAll() {
    const ok = await ask({
      title: '彩排結束，全部還原？',
      body: '兩場的投資、走勢、結果都清除；大螢幕回到盤況畫面、場次回到上半場。名單、帳號、發表順序、作品、投影片都保留。',
      ok: '全部還原',
      tone: 'danger',
    });
    if (!ok) return;
    for (const c of COURSE_IDS) if (!(await act('lab_admin_reset', { course: c }))) return;
    if (ov.stage.mode !== 'market' && !(await act('lab_admin_stage', { action: 'market' }))) return;
    await act('lab_admin_set_active', { course: 'wed' }, '已全部還原，可以正式開始');
  }
  return (
    <Card id="prep-reset" class="danger-card">
      <h2 class="card-title">
        <Eyebrow>07 · 彩排與重置</Eyebrow>
      </h2>
      <p class="muted">彩排完記得還原，正式開始前檢查清單最後一項要打勾</p>
      <div class="btn-row">
        <button class="btn btn-danger btn-lg" disabled={busy} onClick={resetAll}>
          彩排結束：全部還原
        </button>
        {COURSE_IDS.map((c) => (
          <button key={c} class="btn btn-danger" disabled={busy} onClick={() => resetOne(c)}>
            只重置{courseLabel(c)}
          </button>
        ))}
      </div>
    </Card>
  );
}

export function RosterCard({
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
  const { ask, node: confirmNode } = useConfirm();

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
    return rpc<RosterPreview>('lab_admin_roster', { pw, entries: parsed.entries, apply });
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
    const ok = await ask({ title: `用這份 CSV 取代${label}的名單？`, body: '原本的名單會換成這一份。', ok: '取代名單', tone: 'danger' });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await sendRoster(true);
      if (!result.applied) {
        setPreview(result);
        return;
      }
      onApplied(await rpc<AdminOverview>('lab_admin_overview', { pw }));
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
    <Card id="prep-roster">
      {confirmNode}
      <h2 class="card-title">
        <Eyebrow>01 · 名單 Roster</Eyebrow>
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
export function BoardCard({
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
  const { ask, node: confirmNode } = useConfirm();
  const board = ov.board;

  async function reload() {
    onChanged(await rpc<AdminOverview>('lab_admin_overview', { pw }));
  }

  async function send(apply: boolean, clear = false): Promise<AttendancePreview> {
    if (clear) return rpc<AttendancePreview>('lab_admin_attendance', { pw, entries: [], apply: true });
    const parsed = parseAttendanceCsv(csv);
    if (parsed.errors.length) {
      return { ok: false, applied: false, errors: parsed.errors, records: 0, summary: [], unmatched: [] };
    }
    return rpc<AttendancePreview>('lab_admin_attendance', { pw, entries: parsed.entries, apply });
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
    <Card id="prep-board">
      {confirmNode}
      <h2 class="card-title">
        <Eyebrow>05 · 出席率看板（登入動畫）</Eyebrow>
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
              await rpc('lab_admin_board', { pw, visible: !board.visible });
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
              if (!(await ask({ title: '用這份紀錄取代全部出席資料？', ok: '取代出席資料', tone: 'danger' }))) return;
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
              if (!(await ask({ title: '清除全部出席紀錄？', ok: '清除', tone: 'danger' }))) return;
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
