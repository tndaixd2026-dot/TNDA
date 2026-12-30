// 管理員 ① 事前準備：最上面是準備檢查清單，下面照準備的先後排列。
import { useEffect, useState } from 'preact/hooks';
import { parseRosterCsv, rosterToCsv, splitGroupLabel } from '../../shared/roster.ts';
import { taipeiDateTime, taipeiTime, type AdminMaterials, type AdminScoring } from '../../shared/score.ts';
import { COURSE_IDS, COURSE_SHORT, courseLabel, type AdminOverview, type AttendancePreview, type CourseId, type RosterPreview } from '../../shared/types.ts';
import { parseAttendanceCsv } from '../../shared/attendance.ts';
import { rpc } from '../api.ts';
import { Card, Eyebrow, pad2, seriesColor } from '../ui/common.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { OnTop } from './AdminEvent.tsx';
import type { AdminCtx } from './AdminLive.tsx';
import { StartCard, allClean, goAdminTab, rehearsalCount, startOfficial, type Polled } from './AdminScores.tsx';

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

/** 事前準備的每一張卡片，照做的順序；檢查清單和卡片標題用同一份編號 */
const PREP = [
  { id: 'prep-roster', label: '名單' },
  { id: 'prep-accounts', label: '學生密碼' },
  { id: 'prep-judges', label: '業師名單' },
  { id: 'prep-event', label: '當天時間' },
  { id: 'prep-order', label: '發表順序' },
  { id: 'prep-groups', label: '各組作品' },
  { id: 'prep-materials', label: '各組資料' },
  { id: 'prep-board', label: '出席率看板' },
  { id: 'prep-slides', label: '總結投影片' },
  { id: 'prep-reset', label: '彩排還原' },
  { id: 'prep-start', label: '正式評分' },
] as const;
type PrepId = (typeof PREP)[number]['id'];

/** 卡片標題：「03 · 業師名單」 */
export function PrepTitle({ id, note }: { id: PrepId; note?: string }) {
  const i = PREP.findIndex((p) => p.id === id);
  return (
    <h2 class="card-title">
      <Eyebrow>
        {pad2(i + 1)} · {PREP[i].label}
        {note}
      </Eyebrow>
    </h2>
  );
}

const perCourse = (fn: (c: CourseId) => string) => COURSE_IDS.map((c) => `${COURSE_SHORT[c]} ${fn(c)}`).join('｜');

export function Checklist({ ctx, sc, materials }: { ctx: AdminCtx; sc: AdminScoring | null; materials: AdminMaterials | null }) {
  const { ov, pub } = ctx;
  const ev = pub.event;
  const courses = COURSE_IDS.filter((c) => ov.courses[c].groups.length > 0);
  const students = ov.accounts.filter((a) => a.role === 'student');
  const noPw = students.filter((a) => !a.hasPassword).length;
  const info = COURSE_IDS.flatMap((c) => ov.groupInfo[c]);
  const covers = info.filter((g) => g.coverVer !== null).length;
  const slogans = info.filter((g) => g.slogan.trim()).length;
  const clean = allClean(pub);
  const judges = sc?.judges ?? [];
  const homeN = (c: CourseId) => judges.filter((j) => j.courses[c].home).length;
  const judgeTodo = [
    [judges.filter((j) => !j.hasPassword).length, '位沒有密碼'] as const,
    [judges.filter((j) => !COURSE_IDS.some((c) => j.courses[c].home)).length, '位還沒選課堂'] as const,
  ].filter(([n]) => n > 0);
  const groups = courses.flatMap((c) => ov.courses[c].groups.map((g) => ({ c, g })));
  const withFiles = materials ? groups.filter(({ c, g }) => (materials[c].find((x) => x.group === g)?.items.length ?? 0) > 0).length : 0;
  const left = sc ? rehearsalCount(sc, clean) : 0;
  const start = ev.startAt;

  const state: Record<PrepId, { ok: boolean; detail: string }> = {
    'prep-roster': {
      ok: COURSE_IDS.every((c) => ov.courses[c].groups.length >= 2),
      detail: perCourse((c) => `${ov.courses[c].students.length} 人 ${ov.courses[c].groups.length} 組`),
    },
    'prep-accounts': { ok: students.length > 0 && noPw === 0, detail: `${students.length - noPw}/${students.length} 位已設密碼` },
    'prep-judges': {
      ok: courses.length > 0 && courses.every((c) => homeN(c) > 0) && judgeTodo.length === 0,
      detail: sc ? [perCourse((c) => `${homeN(c)} 位`), ...judgeTodo.map(([n, t]) => `${n} ${t}`)].join('｜') : '檢查中…',
    },
    'prep-event': {
      ok: start.wed !== null && start.thu !== null,
      detail: start.wed !== null && start.thu !== null ? `${taipeiDateTime(start.wed)} 開始｜${COURSE_SHORT.thu} ${taipeiTime(start.thu)}` : '還沒設定',
    },
    'prep-order': {
      ok: courses.length > 0 && courses.every((c) => ov.courses[c].orderSet),
      detail: perCourse((c) => (ov.courses[c].orderSet ? '已設定' : '未設定')),
    },
    'prep-groups': {
      ok: info.length > 0 && covers === info.length && slogans === info.length,
      detail: `封面 ${covers}/${info.length}｜一句話介紹 ${slogans}/${info.length}`,
    },
    'prep-materials': { ok: groups.length > 0 && withFiles === groups.length, detail: materials ? `${withFiles}/${groups.length} 組有資料` : '檢查中…' },
    'prep-board': {
      ok: !ov.board.visible || ov.board.wed.weeks + ov.board.thu.weeks > 0,
      detail: ov.board.visible ? `開啟｜${ov.board.wed.students + ov.board.thu.students} 筆學生紀錄` : '關閉',
    },
    'prep-slides': { ok: ov.slides.length > 0, detail: `${ov.slides.length} 頁` },
    'prep-reset': {
      ok: clean && ov.stage.mode === 'market',
      detail: clean ? (ov.stage.mode === 'market' ? '兩場都是未開盤' : '大螢幕還在頒獎或總結畫面') : '有場次已開盤或已計時',
    },
    'prep-start': {
      ok: !!sc && sc.officialAt !== null && left === 0,
      detail: !sc
        ? '檢查中…'
        : left > 0
          ? `業師彩排分數還有 ${left} 筆，按「開始正式評分」清掉`
          : sc.officialAt !== null
            ? `${taipeiDateTime(sc.officialAt)} 開始`
            : '最後一次彩排完，按「開始正式評分」',
    },
  };
  const done = PREP.filter((p) => state[p.id].ok).length;
  return (
    <section class="checklist" aria-label="準備檢查清單">
      <div class="checklist-head">
        <h2 class="live-h">準備檢查</h2>
        <span class={done === PREP.length ? 'check-all' : 'muted'}>
          {done} / {PREP.length} 完成
        </span>
      </div>
      <ol class="checklist-items">
        {PREP.map((it, i) => (
          <li key={it.id}>
            <a href={`#${it.id}`} class={`check ${state[it.id].ok ? 'check-ok' : 'check-todo'}`}>
              <span class="check-mark" aria-hidden="true">
                {state[it.id].ok ? '✓' : '!'}
              </span>
              <span class="ads-sr">{state[it.id].ok ? '完成' : '還沒完成'}</span>
              <span class="check-num">{pad2(i + 1)}</span>
              <span class="check-label">{it.label}</span>
              <span class="check-detail">{state[it.id].detail}</span>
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
      <PrepTitle id="prep-order" />
      <p class="muted">照抽籤結果，從第一個上台的組開始依序點選。當天「下一組上台」會照這個順序</p>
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
    if (!(await ask({ title: `清除${courseLabel(c)}的發表順序？`, body: '當天會改成照組號順序上台', ok: '清除' }))) return;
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
              <span class="order-x" aria-hidden="true">
                ✕
              </span>
              <span class="ads-sr">，移除</span>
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
      {started && <p class="muted">這一場已經有組上台過：改順序只影響之後的「下一組」</p>}
    </div>
  );
}

// ---------- 彩排與重置 ----------

export function ResetCard({ ctx, poll }: { ctx: AdminCtx; poll: Polled<AdminScoring> }) {
  const { ov, busy, act, ask } = ctx;
  /** 確認過得獎組的場次，伺服器不給還原：先帶去取消確認 */
  async function blocked(list: readonly CourseId[]): Promise<boolean> {
    const done = list.filter((c) => poll.data?.courses[c].confirmedAt != null);
    if (done.length === 0) return false;
    const ok = await ask({
      title: '先取消得獎組的確認',
      body: `${done.map(courseLabel).join('、')}已經確認天使投資獎。這次是彩排的話，到「業師評分」按「取消確認」，再回來還原`,
      ok: '到業師評分',
      cancel: '先不要',
    });
    if (ok) goAdminTab('scores');
    return true;
  }
  async function resetOne(c: CourseId) {
    if (await blocked([c])) return;
    const ok = await ask({
      title: `只重置${courseLabel(c)}？`,
      body: '清除這一場的投資、走勢、結果和登入紀錄。名單、發表順序、業師分數、學生互評都保留',
      ok: `重置${courseLabel(c)}`,
      tone: 'danger',
    });
    if (!ok) return;
    await act('lab_admin_reset', { course: c }, `已重置${courseLabel(c)}`);
  }
  async function resetAll() {
    if (await blocked(COURSE_IDS)) return;
    const ok = await ask({
      title: '彩排結束，全部還原？',
      body: `兩場的投資、走勢、結果都清除，大螢幕回到盤況畫面，場次回到${courseLabel('wed')}。名單、帳號、順序、作品、投影片、學生互評都保留，業師的彩排分數下一步另外清`,
      ok: '全部還原',
      tone: 'danger',
    });
    if (!ok) return;
    for (const c of COURSE_IDS) if (!(await act('lab_admin_reset', { course: c }))) return;
    if (ov.stage.mode !== 'market' && !(await act('lab_admin_stage', { action: 'market' }))) return;
    if (!(await act('lab_admin_set_active', { course: 'wed' }))) return;
    // 還原不會動業師分數：還有的話馬上問要不要清
    let sc = poll.data;
    try {
      sc = await rpc<AdminScoring>('lab_admin_scoring', { pw: ctx.pw });
      poll.setData(sc);
    } catch {
      // 用上一次查到的
    }
    const n = sc ? rehearsalCount(sc, true) : 0;
    if (n === 0) return ctx.notify(sc && sc.officialAt === null ? '已全部還原，最後一次彩排完再按「開始正式評分」' : '已全部還原，可以正式開始');
    const go = await ask({
      title: `投資還原了，業師還有 ${n} 筆彩排分數`,
      body: '這是最後一次彩排的話就清掉，正式評分從零開始。還要再彩排就先留著，之後在下面的「正式評分」清',
      ok: '清掉，正式開始',
      cancel: '先留著',
      tone: 'danger',
    });
    if (go) await startOfficial(ctx, poll, n, false, true);
  }
  return (
    <Card id="prep-reset" class="danger-card">
      <PrepTitle id="prep-reset" />
      <p class="muted">清掉彩排的投資和結果，兩場回到未開盤。每次彩排完都可以按</p>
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

/** 最後一步：清掉業師的彩排分數 */
export function OfficialCard({ ctx, poll }: { ctx: AdminCtx; poll: Polled<AdminScoring> }) {
  return (
    <Card id="prep-start">
      <PrepTitle id="prep-start" />
      {poll.data ? <StartCard ctx={ctx} poll={poll} sc={poll.data} /> : <p class="muted">{poll.error ?? '載入中…'}</p>}
      {poll.data && poll.data.officialAt === null && COURSE_IDS.some((c) => poll.data?.courses[c].confirmedAt != null) && (
        <p class="muted">已經確認得獎組，要清掉業師分數得先到「業師評分」取消確認</p>
      )}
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
      return { ok: false, applied: false, errors: parsed.errors, entries: [], courses: [], summary: [], dropped: [], warnings: [] };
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
    const label = preview.courses.map(courseLabel).join('、');
    const notes = (preview.warnings?.length ?? 0) + preview.dropped.length;
    const ok = await ask({
      title: `用這份 CSV 取代${label}的名單？`,
      body: notes ? `原本的名單會換成這一份。預覽裡有 ${notes} 件事要注意，先看過再按` : '原本的名單會換成這一份',
      ok: '取代名單',
      tone: 'danger',
    });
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
      {confirmNode && <OnTop>{confirmNode}</OnTop>}
      <PrepTitle id="prep-roster" />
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
      <p class="muted" id="roster-help">
        每行「姓名, 課堂, 組別」，課堂填週三或週四。改錯字時姓名寫「舊名→新名」，互評和投資會跟著搬
      </p>
      <label class="btn file-btn">
        選擇 CSV 檔
        <input type="file" accept=".csv,text/csv,text/plain" aria-label="選擇 CSV 檔：名單" onChange={loadFile} />
      </label>
      <textarea
        class="text-area"
        rows={6}
        aria-label="貼上名單"
        aria-describedby="roster-help"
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
        <div class="preview" role="status">
          {preview.errors.length > 0 && (
            <ul class="form-error">
              {preview.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          {preview.warnings?.length > 0 && (
            <div class="roster-warn">
              <strong>匯入前先看這 {preview.warnings.length} 件事</strong>
              <ul>
                {preview.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          {preview.summary.map((s) => (
            <div key={s.course}>
              <strong>{courseLabel(s.course)}</strong>：{s.students} 人 ·{' '}
              {s.groups.map((g) => `${splitGroupLabel(g.group).short} ${g.count} 人`).join('、')}
            </div>
          ))}
          {preview.dropped.length > 0 && (
            <div class="roster-warn">
              <strong>匯入後會清除 {preview.dropped.length} 筆投資</strong>
              <ul>
                {preview.dropped.map((d, i) => (
                  <li key={i}>
                    {d.name}，{courseLabel(d.course)}：{d.reason}
                  </li>
                ))}
              </ul>
            </div>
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
      {confirmNode && <OnTop>{confirmNode}</OnTop>}
      <PrepTitle id="prep-board" note="（登入動畫）" />
      <p class="muted">
        登入前播放出席率看板。<strong>會公開姓名與出席率</strong>
      </p>
      <div class="stat-row">
        {COURSE_IDS.map((c) => (
          <div class="stat" key={c}>
            <div class="stat-label">{COURSE_SHORT[c]}</div>
            <div class="stat-value">{board[c].students}</div>
            <div class="muted">位學生 · {board[c].weeks} 週紀錄</div>
          </div>
        ))}
        <div class="stat">
          <div class="stat-label">登入動畫</div>
          <div class="stat-value">{board.visible ? '開' : '關'}</div>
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
      <p class="muted" id="board-help">
        Notion 出勤 CSV，或「課堂, 姓名, 週次, 狀態（參遲假缺）」
      </p>
      <label class="btn file-btn">
        選擇 CSV 檔
        <input type="file" accept=".csv,text/csv,text/plain" aria-label="選擇 CSV 檔：出席紀錄" onChange={loadFile} />
      </label>
      <textarea
        class="text-area"
        rows={5}
        aria-label="貼上出席紀錄"
        aria-describedby="board-help"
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
              名單上找不到、不會匯入：{preview.unmatched.map((u) => `${u.name}（${COURSE_SHORT[u.course]}）`).join('、')}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
