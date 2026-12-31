// 管理員：測試情境、各組資料、當天時間（事前準備）、成績匯出 Excel 與貼上其他成績（結算輸出）。
import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  adoptedPeer,
  courseRoster,
  exportFileName,
  exportGaps,
  exportSheets,
  fromTaipeiInput,
  GRADE_FIELDS,
  mergeGrades,
  parseGrades,
  semesterParts,
  toTaipeiInput,
  type GradeEntry,
} from '../../shared/export.ts';
import { nameKey, splitGroupLabel } from '../../shared/roster.ts';
import { MATERIAL_LABEL, taipeiDateTime, taipeiTime, type AdminMaterials, type EventInfo, type ExportData, type Material, type MaterialKind } from '../../shared/score.ts';
import { COURSE_IDS, COURSE_SHORT, courseLabel, type CourseId } from '../../shared/types.ts';
import { buildXlsx, XLSX_MIME } from '../../shared/xlsx.ts';
import { rpc, storageGet, storageSet } from '../api.ts';
import { Card, Eyebrow } from '../ui/common.tsx';
import type { AdminCtx } from './AdminLive.tsx';
import { PrepTitle, downloadBlob } from './AdminPrep.tsx';
import { SCENE_EVENT } from './AdminScores.tsx';

const message = (err: unknown) => (err instanceof Error ? err.message : '發生錯誤，請再試一次');

function Icon({ d, size = 20 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
const I_DOWNLOAD = 'M12 3V15M7 10L12 15L17 10M4 20H20';
const I_PLUS = 'M12 5V19M5 12H19';
const I_CLOSE = 'M6 6L18 18M18 6L6 18';
const I_OPEN = 'M13 4H20V11M20 4L11 13M9 5H4V20H19V15';
const I_DOWN = 'M6 9L12 15L18 9';
const I_UP = 'M6 15L12 9L18 15';

function CourseSeg({ value, onChange, label }: { value: CourseId; onChange: (c: CourseId) => void; label: string }) {
  return (
    <div class="xt-seg" role="group" aria-label={label}>
      {COURSE_IDS.map((c) => (
        <button key={c} type="button" class={`seg${c === value ? ' seg-on' : ''}`} aria-pressed={c === value} onClick={() => onChange(c)}>
          {courseLabel(c)}
        </button>
      ))}
    </div>
  );
}

// ---------- 測試版：切換情境 ----------

type SceneId = 'peer' | 'live' | 'dark' | 'break' | 'award';
const SCENES: { id: SceneId; label: string; hint: string }[] = [
  { id: 'peer', label: '互評期間', hint: '還沒開盤，學生可以填互評' },
  { id: 'live', label: '提報現場', hint: 'VSAI 報告到一半' },
  { id: 'dark', label: '暗盤倒數', hint: 'VSAI 全部報完，最後倒數中' },
  { id: 'break', label: '中場休息', hint: 'VSAI 封盤了，跨域 9 分鐘後開始' },
  { id: 'award', label: '準備頒獎', hint: '兩場封盤，等你確認得獎組' },
];
const BAR_KEY = 'lab.admin.testbar';
/** 換了情境：資料全部不同，各張卡要重新讀 */
function useSceneChange(fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const on = () => ref.current();
    window.addEventListener(SCENE_EVENT, on);
    return () => window.removeEventListener(SCENE_EVENT, on);
  }, []);
}

/** 測試版：切換情境（每個分頁最上面；pub.event.test 才顯示） */
export function TestBar({ ctx }: { ctx: AdminCtx }) {
  const [open, setOpen] = useState(() => {
    const saved = storageGet(BAR_KEY);
    // 手機畫面小（橫拿也是），先收起來
    return saved ? saved === 'open' : window.innerWidth > 720 && window.innerHeight > 500;
  });
  const [going, setGoing] = useState<SceneId | null>(null);
  if (!ctx.pub.event?.test) return null;

  function toggle() {
    storageSet(BAR_KEY, open ? 'closed' : 'open');
    setOpen(!open);
  }
  async function go(s: (typeof SCENES)[number]) {
    const ok = await ctx.ask({
      title: `切換到「${s.label}」？`,
      body: (
        <>
          {s.hint}
          <br />
          現在的測試資料會清掉重來。帳號密碼不變，手機不用重新登入
        </>
      ),
      ok: '切換',
    });
    if (!ok) return;
    setGoing(s.id);
    const done = await ctx.act('lab_admin_test_scene', { scene: s.id }, `已切換到「${s.label}」`);
    setGoing(null);
    if (done) {
      clearDrafts();
      window.dispatchEvent(new Event(SCENE_EVENT));
    }
  }
  return (
    <section class={`test-bar${open ? ' open' : ''}`} aria-label="測試版">
      <button type="button" class="test-bar-head" aria-expanded={open} aria-controls="test-scenes" onClick={toggle}>
        <span class="test-bar-title">測試版，資料都是假的</span>
        <span class="test-bar-toggle">
          {open ? '收起' : '切換情境'}
          <Icon d={open ? I_UP : I_DOWN} size={18} />
        </span>
      </button>
      {open && (
        <div id="test-scenes" class="test-scenes">
          {SCENES.map((s) => (
            <button key={s.id} type="button" class="test-scene" disabled={ctx.busy || going !== null} onClick={() => void go(s)}>
              <strong>{going === s.id ? '切換中…' : s.label}</strong>
              <span>{s.hint}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

// ---------- 各組資料 ----------

const KINDS: readonly { kind: MaterialKind; add: string; titlePh: string }[] = [
  { kind: 'deck', add: '加簡報連結', titlePh: '名稱，例如：期末簡報' },
  { kind: 'work', add: '加作品連結', titlePh: '名稱，例如：作品影片' },
  { kind: 'home', add: '加作業連結', titlePh: '名稱，例如：作業一' },
  { kind: 'feedback', add: '加回饋摘要', titlePh: '哪一次，例如：期中提報' },
];
const URL_OK = /^https:\/\/[^\s<>"]+$/i;
const DRAFT_KEY = 'lab.admin.materials';

interface DraftItem extends Omit<Material, 'id'> {
  key: string;
}
type Drafts = Record<string, DraftItem[]>;
let itemSeq = 0;
const newKey = () => `m${Date.now().toString(36)}${++itemSeq}`;
const draftId = (c: CourseId, g: string) => `${c}|${g}`;

// 還沒存的內容放在這個瀏覽器分頁裡：換組、切到別的分頁、不小心重新整理都還在
function loadDrafts(): Drafts {
  try {
    return JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? '{}') as Drafts;
  } catch {
    return {};
  }
}
function storeDrafts(d: Drafts) {
  try {
    if (Object.keys(d).length) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    else sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // 存不了就只留在畫面上
  }
}
function clearDrafts() {
  storeDrafts({});
}

/** 依種類排好、只留要存的欄位（比較有沒有改過、送出時都用這個） */
function pack(items: readonly Omit<Material, 'id'>[]) {
  return KINDS.flatMap(({ kind }) => items.filter((m) => m.kind === kind).map(({ title, url, body }) => ({ kind, title, url, body })));
}
const isBlank = (m: Omit<Material, 'id'>) => !m.title.trim() && !m.url.trim() && !m.body.trim();
function itemError(m: Omit<Material, 'id'>): string | null {
  if (isBlank(m) || m.kind === 'feedback') return null;
  const url = m.url.trim();
  if (!url) return '還沒貼網址';
  if (!URL_OK.test(url)) return '網址要用 https:// 開頭，中間不能有空格';
  return null;
}

/** 各組資料：業師評分時點開組別會看到（事前準備分頁） */
export function MaterialsCard({ ctx, onLoaded }: { ctx: AdminCtx; /** 讀到或存好時告訴檢查清單 */ onLoaded?: (m: AdminMaterials) => void }) {
  const { pw, ov, notify, ask } = ctx;
  const [course, setCourse] = useState<CourseId>(ov.active);
  const [picked, setPicked] = useState<Partial<Record<CourseId, string>>>({});
  const [saved, setSaved] = useState<AdminMaterials | null>(null);
  const [drafts, setDraftsRaw] = useState<Drafts>(loadDrafts);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** 要顯示錯誤的項目：離開網址欄，或按過儲存 */
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const root = useRef<HTMLDivElement>(null);
  const focusKey = useRef<string | null>(null);

  const setDrafts = (fn: (d: Drafts) => Drafts) =>
    setDraftsRaw((d) => {
      const next = fn(d);
      storeDrafts(next);
      return next;
    });

  useEffect(() => {
    if (saved) onLoaded?.(saved);
  }, [saved, onLoaded]);
  const load = useCallback(async () => {
    try {
      setSaved(await rpc<AdminMaterials>('lab_admin_materials', { pw }));
      setError(null);
    } catch (err) {
      setError(message(err));
    }
  }, [pw]);
  // 名單換了（組別不同）也要重新讀
  const groupSig = JSON.stringify(COURSE_IDS.map((c) => ov.courses[c].groups));
  useEffect(() => void load(), [load, groupSig]);
  useSceneChange(() => {
    setDraftsRaw({});
    void load();
  });

  // 新增一筆後，游標直接放進去
  useLayoutEffect(() => {
    if (!focusKey.current) return;
    const input = root.current?.querySelector<HTMLInputElement>(`[data-item="${focusKey.current}"] input`);
    if (!input) return;
    focusKey.current = null;
    input.focus();
  });

  const groups = ov.courses[course].groups;
  const group = groups.includes(picked[course] ?? '') ? (picked[course] as string) : (groups[0] ?? null);
  const savedOf = (c: CourseId, g: string): Material[] => saved?.[c].find((x) => x.group === g)?.items ?? [];
  const isDirty = (c: CourseId, g: string) => {
    const d = drafts[draftId(c, g)];
    return !!d && JSON.stringify(pack(d)) !== JSON.stringify(pack(savedOf(c, g)));
  };
  const unsaved = saved ? COURSE_IDS.flatMap((c) => ov.courses[c].groups.filter((g) => isDirty(c, g)).map((g) => ({ c, g }))) : [];

  // 還有沒存的內容就關掉分頁：讓瀏覽器再問一次
  const hasUnsaved = unsaved.length > 0;
  useEffect(() => {
    if (!hasUnsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsaved]);

  const id = group === null ? '' : draftId(course, group);
  const items: DraftItem[] = group === null ? [] : (drafts[id] ?? savedOf(course, group).map(({ id: n, ...m }) => ({ ...m, key: `s${n}` })));
  const dirty = group !== null && saved !== null && isDirty(course, group);

  function edit(next: DraftItem[]) {
    // 改回和上次儲存的一樣：不算修改
    const same = group !== null && JSON.stringify(pack(next)) === JSON.stringify(pack(savedOf(course, group)));
    setDrafts((d) => (same ? drop(d, id) : { ...d, [id]: next }));
  }
  const patch = (key: string, p: Partial<DraftItem>) => edit(items.map((m) => (m.key === key ? { ...m, ...p } : m)));
  function add(kind: MaterialKind) {
    const key = newKey();
    focusKey.current = key;
    edit([...items, { key, kind, title: '', url: '', body: '' }]);
  }
  function drop(d: Drafts, key: string): Drafts {
    const next = { ...d };
    delete next[key];
    return next;
  }
  async function discard() {
    if (!(await ask({ title: `放棄${splitGroupLabel(group!).short}的修改？`, body: '會回到上次儲存的內容', ok: '放棄修改', tone: 'danger' }))) return;
    setDrafts((d) => drop(d, id));
  }
  async function save() {
    if (group === null) return;
    const bad = items.find((m) => itemError(m) !== null);
    if (bad) {
      setTouched((t) => ({ ...t, ...Object.fromEntries(items.map((m) => [m.key, true])) }));
      root.current?.querySelector<HTMLInputElement>(`[data-item="${bad.key}"] input[type="url"]`)?.focus();
      return;
    }
    const sent = drafts[id];
    const key = id;
    setSaving(true);
    try {
      const body = pack(items.filter((m) => !isBlank(m))).map((m) => ({ ...m, title: m.title.trim() || (m.kind === 'feedback' ? '' : MATERIAL_LABEL[m.kind]), url: m.url.trim() }));
      setSaved(await rpc<AdminMaterials>('lab_admin_material_save', { pw, course, grp: group, items: body }));
      // 儲存途中又改了：新的內容留著，繼續顯示「還沒儲存」
      setDrafts((d) => (d[key] === sent ? drop(d, key) : d));
      notify(`${COURSE_SHORT[course]}${splitGroupLabel(group).short}的資料已儲存`);
    } catch (err) {
      notify(message(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card id="prep-materials" class="xt">
      <PrepTitle id="prep-materials" />
      <p class="muted">業師評分時點開組別就會看到：簡報、作品、過去作業的連結，和之前給過的回饋</p>
      <CourseSeg value={course} onChange={setCourse} label="課堂" />
      {error && (
        <p class="form-error" role="status">
          {error}{' '}
          <button type="button" class="link-btn" onClick={() => void load()}>
            再試一次
          </button>
        </p>
      )}
      {!saved && !error && <p class="muted">載入中…</p>}
      {saved && groups.length === 0 && <p class="muted">先匯入名單</p>}
      {saved && group !== null && (
        <div ref={root}>
          <div class="mt-groups" role="group" aria-label="組別">
            {groups.map((g) => {
              const n = savedOf(course, g).length;
              const d = isDirty(course, g);
              return (
                <button key={g} type="button" class={`mt-group${g === group ? ' on' : ''}`} aria-pressed={g === group} onClick={() => setPicked((p) => ({ ...p, [course]: g }))}>
                  <strong>{splitGroupLabel(g).short}</strong>
                  <span class={d ? 'mt-dirty' : ''}>{d ? '還沒儲存' : n ? `${n} 筆` : '沒有資料'}</span>
                </button>
              );
            })}
          </div>
          <div class="mt-editor">
            <h3 class="mt-name">
              {splitGroupLabel(group).short}
              {splitGroupLabel(group).nick && <span>{splitGroupLabel(group).nick}</span>}
            </h3>
            {KINDS.map((k) => (
              <fieldset key={k.kind} class="mt-kind">
                <legend>{MATERIAL_LABEL[k.kind]}</legend>
                {items
                  .filter((m) => m.kind === k.kind)
                  .map((m) => (
                    <MaterialRow
                      key={m.key}
                      item={m}
                      titlePh={k.titlePh}
                      error={touched[m.key] ? itemError(m) : null}
                      onChange={(p) => patch(m.key, p)}
                      onTouched={() => setTouched((t) => ({ ...t, [m.key]: true }))}
                      onRemove={() => edit(items.filter((x) => x.key !== m.key))}
                    />
                  ))}
                <button type="button" class="mt-add" onClick={() => add(k.kind)}>
                  <Icon d={I_PLUS} />
                  {k.add}
                </button>
              </fieldset>
            ))}
            <div class="xt-actions">
              <button type="button" class="btn btn-primary btn-lg" disabled={!dirty || saving} onClick={() => void save()}>
                {saving ? '儲存中…' : dirty ? `儲存${splitGroupLabel(group).short}` : '已儲存'}
              </button>
              {dirty && (
                <button type="button" class="btn" disabled={saving} onClick={() => void discard()}>
                  放棄修改
                </button>
              )}
            </div>
            <p class="xt-note" role="status">
              {unsaved.length > 0 && `還沒儲存：${unsaved.map(({ c, g }) => `${COURSE_SHORT[c]}${splitGroupLabel(g).short}`).join('、')}`}
            </p>
          </div>
        </div>
      )}
    </Card>
  );
}

function MaterialRow({
  item,
  titlePh,
  error,
  onChange,
  onTouched,
  onRemove,
}: {
  item: DraftItem;
  titlePh: string;
  error: string | null;
  onChange: (p: Partial<DraftItem>) => void;
  onTouched: () => void;
  onRemove: () => void;
}) {
  const feedback = item.kind === 'feedback';
  const label = MATERIAL_LABEL[item.kind];
  const url = item.url.trim();
  function leaveUrl() {
    // 只貼了「drive.google.com/…」：幫忙補上 https://
    if (/^[\w-]+(\.[\w-]+)+([/?#]\S*)?$/.test(url)) onChange({ url: `https://${url}` });
    else if (url !== item.url) onChange({ url });
    onTouched();
  }
  return (
    <div class={`mt-row${feedback ? ' mt-row-text' : ''}`} data-item={item.key}>
      <input
        class="text-input mt-title"
        value={item.title}
        maxLength={200}
        placeholder={titlePh}
        aria-label={`${label}的名稱`}
        onInput={(e) => onChange({ title: (e.target as HTMLInputElement).value })}
      />
      {feedback ? (
        <textarea
          class="text-area mt-body"
          rows={3}
          value={item.body}
          maxLength={4000}
          placeholder="業師當時說了什麼，寫重點就好"
          aria-label={`${label}的內容`}
          onInput={(e) => onChange({ body: (e.target as HTMLTextAreaElement).value })}
        />
      ) : (
        <input
          class="text-input mt-url"
          type="url"
          inputMode="url"
          autocapitalize="off"
          autocomplete="off"
          spellcheck={false}
          value={item.url}
          maxLength={1000}
          placeholder="https://"
          aria-label={`${label}的網址`}
          aria-invalid={error !== null}
          aria-describedby={error ? `${item.key}-err` : undefined}
          onInput={(e) => onChange({ url: (e.target as HTMLInputElement).value })}
          onBlur={leaveUrl}
        />
      )}
      <span class="mt-tools">
        {!feedback && URL_OK.test(url) && (
          <a class="mt-icon" href={url} target="_blank" rel="noreferrer noopener" aria-label={`打開${item.title || label}`}>
            <Icon d={I_OPEN} />
          </a>
        )}
        <button type="button" class="mt-icon" aria-label={`刪除${item.title || label}`} onClick={onRemove}>
          <Icon d={I_CLOSE} />
        </button>
      </span>
      {error && (
        <p class="form-error mt-error" id={`${item.key}-err`}>
          {error}
        </p>
      )}
    </div>
  );
}

// ---------- 當天時間與互評期間 ----------

type EventField = 'wedStart' | 'thuStart' | 'breakAt' | 'endAt' | 'peerOpenAt' | 'peerCloseAt';
type EventForm = Record<EventField, string>;

/** 沒有另外設定時，中場休息、最後一組結束的時間：開始時間＋組數 × 每組分鐘數 */
function autoTimes(ev: EventInfo, wed: number | null, thu: number | null) {
  const after = (start: number | null, c: CourseId) => (start === null ? null : start + ev.orders[c].length * ev.slotMin * 60_000);
  return { breakAt: after(wed, 'wed'), endAt: after(thu, 'thu') };
}
/** 公開狀態裡的中場、結束時間是「算好的」：和自動算的一樣就當作沒有另外設定 */
function eventForm(ev: EventInfo): EventForm {
  const auto = autoTimes(ev, ev.startAt.wed, ev.startAt.thu);
  const own = (v: number | null, a: number | null) => (v !== null && a !== null && Math.abs(v - a) < 1000 ? '' : toTaipeiInput(v));
  return {
    wedStart: toTaipeiInput(ev.startAt.wed),
    thuStart: toTaipeiInput(ev.startAt.thu),
    breakAt: own(ev.breakAt, auto.breakAt),
    endAt: own(ev.endAt, auto.endAt),
    peerOpenAt: toTaipeiInput(ev.peerOpenAt),
    peerCloseAt: toTaipeiInput(ev.peerCloseAt),
  };
}

export function EventCard({ ctx }: { ctx: AdminCtx }) {
  const { pw, pub, notify } = ctx;
  const ev = pub.event;
  const current = eventForm(ev);
  const sig = JSON.stringify(current);
  const [form, setForm] = useState<EventForm>(current);
  /** 開始編輯時的內容：只送出真的改過的欄位 */
  const base = useRef<EventForm>(current);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(form) !== JSON.stringify(base.current);
  useEffect(() => {
    // 別人改了時間、換了情境：沒有正在編輯就跟著更新
    if (dirty) return;
    base.current = current;
    setForm(current);
  }, [sig]);
  useSceneChange(() => {
    base.current = eventForm(ctx.pub.event);
    setForm(base.current);
  });

  const t = Object.fromEntries((Object.keys(form) as EventField[]).map((k) => [k, fromTaipeiInput(form[k])])) as Record<EventField, number | null | undefined>;
  const auto = autoTimes(ev, t.wedStart ?? null, t.thuStart ?? null);
  const errors: Partial<Record<EventField, string>> = {};
  for (const k of Object.keys(form) as EventField[]) {
    if (t[k] === undefined) errors[k] = '時間格式不對';
    else if (t[k] === null && k !== 'breakAt' && k !== 'endAt') errors[k] = '要填時間';
  }
  if (t.wedStart && t.thuStart && t.thuStart <= t.wedStart) errors.thuStart = '要晚於 VSAI 開始';
  if (t.wedStart && t.breakAt && t.breakAt <= t.wedStart) errors.breakAt = '要晚於 VSAI 開始';
  if (t.thuStart && t.endAt && t.endAt <= t.thuStart) errors.endAt = '要晚於跨域開始';
  if (t.peerOpenAt && t.peerCloseAt && t.peerCloseAt <= t.peerOpenAt) errors.peerCloseAt = '要晚於開放時間';
  const valid = Object.keys(errors).length === 0;

  async function save(e: Event) {
    e.preventDefault();
    if (!valid || !dirty) return;
    const patch: Partial<Record<EventField, number | null>> = {};
    for (const k of Object.keys(form) as EventField[]) if (form[k] !== base.current[k]) patch[k] = t[k] ?? null;
    setBusy(true);
    try {
      const next = eventForm(await rpc<EventInfo>('lab_admin_event', { pw, patch }));
      base.current = next;
      setForm(next);
      notify('時間已儲存');
    } catch (err) {
      notify(message(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  const field = (k: EventField, label: string, help?: ComponentChildren) => (
    <div class="ev-field">
      <label class="field-label" for={`ev-${k}`}>
        {label}
      </label>
      <input
        id={`ev-${k}`}
        class="text-input ev-input"
        type="datetime-local"
        value={form[k]}
        aria-invalid={!!errors[k]}
        aria-describedby={`ev-${k}-help`}
        onInput={(e) => {
          const v = (e.target as HTMLInputElement).value;
          setForm((f) => ({ ...f, [k]: v }));
        }}
      />
      <div id={`ev-${k}-help`} class="ev-help">
        {errors[k] ? <span class="form-error">{errors[k]}</span> : help}
      </div>
    </div>
  );
  const autoHelp = (k: 'breakAt' | 'endAt') =>
    form[k] === '' ? (
      <span class="muted">空著就照上台順序算：{auto[k] === null ? '—' : taipeiDateTime(auto[k] as number)}</span>
    ) : (
      <button type="button" class="link-btn" onClick={() => setForm((f) => ({ ...f, [k]: '' }))}>
        改回自動算{auto[k] === null ? '' : `（${taipeiTime(auto[k] as number)}）`}
      </button>
    );

  return (
    <Card id="prep-event" class="xt">
      <PrepTitle id="prep-event" note="與互評期間" />
      <p class="muted">全部都是台灣時間，每組 {ev.slotMin} 分鐘。畫面上方的倒數、學生能不能填互評都照這裡</p>
      <form onSubmit={save}>
        <div class="ev-grid">
          {field('wedStart', 'VSAI（週三）第一組開始')}
          {field('breakAt', '中場休息', autoHelp('breakAt'))}
          {field('thuStart', '跨域（週四）第一組開始')}
          {field('endAt', '最後一組結束', autoHelp('endAt'))}
          {field('peerOpenAt', '互評開放')}
          {field('peerCloseAt', '互評截止', <span class="muted">到了這個時間就不能再填</span>)}
        </div>
        <div class="xt-actions">
          <button type="submit" class="btn btn-primary btn-lg" disabled={!dirty || !valid || busy}>
            {busy ? '儲存中…' : dirty ? '儲存時間' : '已儲存'}
          </button>
          {dirty && (
            <button type="button" class="btn" disabled={busy} onClick={() => setForm(base.current)}>
              放棄修改
            </button>
          )}
          {dirty && (
            <span class="xt-note" role="status">
              還沒儲存
            </span>
          )}
        </div>
      </form>
    </Card>
  );
}

// ---------- 匯出 Excel、貼上其他成績 ----------

const SHEET_NOTES: [string, string][] = [
  ['VSAI 學期成績', '出缺席 25%、作業 25%、期末專題 50%'],
  ['跨域 學期成績', '個人 30%、團隊 40%、自評互評 30%'],
  ['業師原始分數', '每位業師每一組的三項分數'],
  ['天使投資獎', '各組平均、名次、得獎組'],
  ['互評原始資料', '誰寫的都看得到，不要外傳'],
  ['互評成績', '系統算的、調整後、最後採用的'],
];

export function ExportCard({ ctx }: { ctx: AdminCtx }) {
  const { pw, ov, notify } = ctx;
  const [data, setData] = useState<ExportData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [making, setMaking] = useState(false);

  const load = useCallback(async (): Promise<ExportData | null> => {
    try {
      const d = await rpc<ExportData>('lab_admin_export', { pw });
      setData(d);
      setError(null);
      return d;
    } catch (err) {
      setError(message(err));
      return null;
    }
  }, [pw]);
  // 業師、學生還在填：每 20 秒更新一次「還缺什麼」
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 20_000);
    return () => clearInterval(timer);
  }, [load]);
  useSceneChange(() => void load());

  async function download() {
    setMaking(true);
    // 下載前一定重新讀一次，檔案裡是當下最新的分數
    const d = await load();
    if (d) {
      try {
        const name = exportFileName(d.at);
        await downloadBlob(new Blob([buildXlsx(exportSheets(d, ov.roster)) as BlobPart], { type: XLSX_MIME }), name);
        notify(`Excel 做好了：${name}`);
      } catch (err) {
        notify(message(err), 'error');
      }
    } else notify('下載失敗，請再試一次', 'error');
    setMaking(false);
  }

  const courses = COURSE_IDS.filter((c) => ov.courses[c].groups.length > 0);
  return (
    <Card id="results-export" class="xt">
      <h2 class="card-title">
        <Eyebrow>期末成績</Eyebrow>
      </h2>
      <button type="button" class="btn btn-primary btn-lg ex-download" disabled={making} onClick={() => void download()}>
        <Icon d={I_DOWNLOAD} size={24} />
        {making ? '製作中…' : '下載 Excel'}
      </button>
      {error && (
        <p class="form-error" role="status">
          {error}
        </p>
      )}
      <div class="ex-cols">
        <div>
          <h3 class="sub-title">檔案裡有 6 張表</h3>
          <ol class="ex-sheets">
            {SHEET_NOTES.map(([name, note]) => (
              <li key={name}>
                <strong>{name}</strong>
                <span>{note}</span>
              </li>
            ))}
          </ol>
        </div>
        <div>
          <h3 class="sub-title">還缺什麼</h3>
          {!data && !error && <p class="muted">檢查中…</p>}
          {data && courses.map((c) => <GapList key={c} c={c} data={data} ctx={ctx} />)}
          {courses.length === 0 && <p class="muted">還沒有名單</p>}
          <p class="muted ex-foot">缺的地方會空著，總分寫「待補」；之後在 Excel 裡補上數字，總分會自己算</p>
        </div>
      </div>
      <GradePaste ctx={ctx} data={data} reload={load} />
    </Card>
  );
}

function GapList({ c, data, ctx }: { c: CourseId; data: ExportData; ctx: AdminCtx }) {
  const list = courseRoster(ctx.ov.roster, c);
  const gaps = exportGaps(data, ctx.ov.roster, c);
  const done = list.filter((r) => semesterParts(data, r).every((p) => p !== null)).length;
  // 互評有人被助教調整過，下載前提醒一下數量
  const adjusted = c === 'thu' ? data.peer.courses.thu.filter((s) => s.adjusted !== null && adoptedPeer(s) !== null).length : 0;
  return (
    <div class="ex-course">
      <div class="ex-course-head">
        <strong>{courseLabel(c)}</strong>
        <span>
          總分算好 {done}／{list.length} 位
        </span>
      </div>
      {gaps.length === 0 ? (
        <p class="ex-ok">都齊了</p>
      ) : (
        <ul class="ex-gaps">
          {gaps.map((g) => (
            <li key={g.text}>
              {g.who.length === 0 ? (
                <span class="ex-gap">{g.text}</span>
              ) : (
                <details>
                  <summary class="ex-gap">{g.text}</summary>
                  <p>{g.who.join('、')}</p>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {adjusted > 0 && <p class="muted">互評有 {adjusted} 位用調整後的分數</p>}
    </div>
  );
}

interface GradeCheck {
  ok: boolean;
  errors: string[];
  rows: number;
  summary: string[];
  changed: string[];
}
interface GradesResult {
  ok: boolean;
  applied: boolean;
  rows: number;
  errors: string[];
}
const PASTE_PH: Record<CourseId, string> = { wed: '姓名\t出缺席\t作業\n王小明\t90\t85', thu: '姓名\t個人\n王小明\t88' };

function GradePaste({ ctx, data, reload }: { ctx: AdminCtx; data: ExportData | null; reload: () => Promise<ExportData | null> }) {
  const { pw, ov, notify } = ctx;
  const [course, setCourse] = useState<CourseId>('wed');
  const [text, setText] = useState('');
  const [check, setCheck] = useState<GradeCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const fields = GRADE_FIELDS[course];
  const have = data ? courseRoster(ov.roster, course).filter((r) => fields.every((f) => (data.extra[course][r.name]?.[f.key] ?? null) !== null)).length : null;

  const send = (entries: GradeEntry[], apply: boolean) => rpc<GradesResult>('lab_admin_grades_save', { pw, course, entries, apply });

  /** 解析＋和現有分數合併。每次都重新讀現有的分數，別人剛改過的不會被蓋回去 */
  async function prepare() {
    const parsed = parseGrades(course, text);
    const rows = parsed.rows.filter((r) => Object.keys(r.values).length > 0);
    const fresh = await reload();
    if (!fresh) throw new Error('連線失敗，請再試一次');
    return { parsed, rows, entries: mergeGrades(rows, fresh.extra[course]), old: fresh.extra[course] };
  }

  async function doCheck() {
    setBusy(true);
    setCheck(null);
    try {
      const { parsed, rows, entries, old } = await prepare();
      const errors = parsed.errors.slice();
      if (entries.length) {
        const r = await send(entries, false);
        // 資料庫說的「第幾筆」換成貼上內容的第幾行，比較好找
        errors.push(...r.errors.map((m) => m.replace(/^第 (\d+) 筆/, (all, n) => (rows[Number(n) - 1] ? `第 ${rows[Number(n) - 1].line} 行` : all))));
      } else if (errors.length === 0) errors.push('每一行都沒有分數');
      const oldBy = new Map(Object.entries(old).map(([n, g]) => [nameKey(n), g]));
      const changed: string[] = [];
      for (const r of rows) {
        for (const f of fields) {
          const before = oldBy.get(nameKey(r.name))?.[f.key] ?? null;
          const after = r.values[f.key];
          if (after !== undefined && before !== null && before !== after) changed.push(`${r.name} ${f.label} ${before} → ${after}`);
        }
      }
      setCheck({
        ok: errors.length === 0,
        errors,
        rows: rows.length,
        summary: fields.map((f) => `${f.label} ${rows.filter((r) => r.values[f.key] !== undefined).length} 筆`),
        changed,
      });
    } catch (err) {
      notify(message(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function doApply() {
    setBusy(true);
    try {
      const { entries } = await prepare();
      const r = await send(entries, true);
      if (!r.applied) {
        setCheck({ ok: false, errors: r.errors, rows: r.rows, summary: [], changed: [] });
        return;
      }
      notify(`已更新 ${r.rows} 位學生的分數`);
      setText('');
      setCheck(null);
      await reload();
    } catch (err) {
      notify(message(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="ex-paste">
      <h3 class="sub-title">貼上其他成績</h3>
      <p class="muted">出缺席、作業、個人分數是平常另外算的，從試算表整塊複製過來貼上</p>
      <CourseSeg
        value={course}
        label="貼到哪一堂課"
        onChange={(c) => {
          setCourse(c);
          setCheck(null);
        }}
      />
      <label class="field-label" for="ex-paste">
        {courseLabel(course)}：姓名、{fields.map((f) => f.label).join('、')}
        {have !== null && <span class="ex-have">目前 {have} 位有分數</span>}
      </label>
      <textarea
        id="ex-paste"
        class="text-area"
        rows={6}
        value={text}
        placeholder={PASTE_PH[course]}
        spellcheck={false}
        onInput={(e) => {
          setText((e.target as HTMLTextAreaElement).value);
          setCheck(null);
        }}
      />
      <p class="muted">有沒有標題列都可以，空格不會蓋掉原本的分數</p>
      <div class="xt-actions">
        <button type="button" class={`btn btn-lg${check?.ok ? '' : ' btn-solid'}`} disabled={busy || !text.trim()} onClick={() => void doCheck()}>
          {busy && !check ? '檢查中…' : '檢查'}
        </button>
        <button type="button" class="btn btn-lg btn-primary" disabled={busy || !check?.ok} onClick={() => void doApply()}>
          {check?.ok ? `套用 ${check.rows} 筆` : '套用'}
        </button>
      </div>
      <div role="status">
        {check?.ok && (
          <div class="ex-check">
            <strong>{check.rows} 筆都沒問題，還沒存進去，按「套用」才會存</strong>
            <span>{check.summary.join('、')}</span>
            {check.changed.length > 0 && (
              <details>
                <summary>會改掉 {check.changed.length} 個原本的分數</summary>
                <p>{check.changed.join('、')}</p>
              </details>
            )}
          </div>
        )}
        {check && !check.ok && (
          <div class="ex-check ex-check-bad">
            <strong>有 {check.errors.length} 個地方要改，改好再檢查一次</strong>
            <ul>
              {check.errors.slice(0, 12).map((e) => (
                <li key={e}>{e}</li>
              ))}
              {check.errors.length > 12 && <li>還有 {check.errors.length - 12} 個</li>}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
