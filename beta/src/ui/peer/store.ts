// 互評的資料與自動存檔。放在分頁之外（Home.tsx 的 StudentPages），切到投資再回來、斷網、關掉分頁都不會掉資料。
//
// 每次改動馬上寫進這台裝置（localStorage），停手 0.8 秒後送到伺服器；送不出去就每 5 秒、恢復連線時再試。
// 兩台裝置都在填：存檔時帶著「這台最後看到的版本」，伺服器有更新的內容就不會蓋掉，改成逐格合併（mergeForms）。
import { useEffect, useReducer, useRef } from 'preact/hooks';
import { emptyPeerForm, peerAnswersDone, type PeerCourse, type PeerDraftSaved, type PeerForm, type PeerState } from '../../../shared/score.ts';
import type { CourseId, PublicState } from '../../../shared/types.ts';
import { ApiError, rpc, storageGet, storageSet, type Live } from '../../api.ts';

const DEBOUNCE_MS = 800;
const RETRY_MS = 5_000;
const REFRESH_MS = 20_000;

/** 還在送的草稿（登出時等它們送完） */
const saving = new Set<Promise<void>>();
/** 等所有草稿送完；送出途中又改的會接著再送一次，所以多看一眼 */
export async function peerIdle(): Promise<void> {
  while (saving.size > 0) {
    await Promise.all(saving);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** 這台裝置改過的格子 → 什麼時候改的（伺服器時間） */
type Touched = Record<string, number>;

/** 這台裝置上還沒送到伺服器的草稿 */
interface LocalDraft {
  form: PeerForm;
  /** 最後一次改動（伺服器時間） */
  at: number;
  /** 送出去、還沒收到回應的內容：伺服器上若剛好是其中一份，代表只是沒收到回應，這台的比較新 */
  sent: string[];
  /** 開始改之前伺服器上的版本和內容，還有這台改了哪幾格（合併用） */
  seen: number;
  base: PeerForm;
  touched: Touched;
}

export interface PeerSlot {
  info: PeerCourse;
  form: PeerForm;
  /** 送出之後按了「修改」，或有改過還沒重新送出的草稿 */
  editing: boolean;
  /** 有改動還沒存到伺服器 */
  dirty: boolean;
  saving: boolean;
  submitting: boolean;
  /** 上一次存檔失敗的原因 */
  failed: false | 'network' | 'server';
}
interface Slot extends PeerSlot {
  sent: string[];
  /** 看過的最新一次伺服器版本（草稿或送出）的時間和內容 */
  knownAt: number;
  base: PeerForm;
  touched: Touched;
  editedAt: number;
  /** 每次改動 +1：存檔途中又改了，就再存一次 */
  rev: number;
  /** 最後一次寫入完成的編號：比它早開始的查詢是舊的，不採用 */
  wroteSeq: number;
  timer: ReturnType<typeof setTimeout> | null;
  inflight: Promise<void> | null;
}

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'offline' | 'error';

/** 內容比較用：固定順序，忽略名單以外的欄位 */
function canon(form: PeerForm, members: PeerCourse['members']): string {
  return JSON.stringify([
    members.map((m) => [m.name, [0, 1, 2].map((i) => form.scores[m.name]?.[i] ?? null), m.self ? '' : (form.notes[m.name] ?? '').trim()]),
    form.role.trim(),
    form.thanks.trim(),
  ]);
}

/** 把存過的內容對到現在的組員（中途改名單時，還在組裡的人保留原本填的） */
function fitForm(form: Partial<PeerForm> | null | undefined, members: PeerCourse['members']): PeerForm {
  const out = emptyPeerForm(members);
  if (!form) return out;
  for (const m of members) {
    const s = form.scores?.[m.name];
    if (Array.isArray(s)) out.scores[m.name] = [0, 1, 2].map((i) => (typeof s[i] === 'number' ? s[i] : null));
    const note = form.notes?.[m.name];
    if (!m.self && typeof note === 'string') out.notes[m.name] = note;
  }
  if (typeof form.role === 'string') out.role = form.role;
  if (typeof form.thanks === 'string') out.thanks = form.thanks;
  return out;
}

/** 表單的每一格：分數一題一格、印象一人一格、最後兩題 */
interface Cell {
  key: string;
  get: (f: PeerForm) => number | string | null;
  set: (f: PeerForm, v: number | string | null) => void;
}
function cellsOf(members: PeerCourse['members']): Cell[] {
  const cells: Cell[] = [
    { key: 'role', get: (f) => f.role, set: (f, v) => void (f.role = v as string) },
    { key: 'thanks', get: (f) => f.thanks, set: (f, v) => void (f.thanks = v as string) },
  ];
  for (const { name, self } of members) {
    for (const i of [0, 1, 2]) cells.push({ key: `${i}:${name}`, get: (f) => f.scores[name]?.[i] ?? null, set: (f, v) => void (f.scores[name][i] = v as number | null) });
    if (!self) cells.push({ key: `n:${name}`, get: (f) => f.notes[name] ?? '', set: (f, v) => void (f.notes[name] = v as string) });
  }
  return cells;
}
const blankCell = (v: number | string | null) => v === null || (typeof v === 'string' && v.trim() === '');

/**
 * 兩邊都改過時逐格合併：一邊空白就用有內容的；只有一邊改過用改過的；兩邊都改過用比較晚改的。
 * 已經送出過的版本（submittedAt）之後，只有更晚的修改才算。
 */
export function mergeForms(
  mine: { form: PeerForm; base: PeerForm; touched: Touched },
  server: { form: PeerForm; at: number; submittedAt: number },
  members: PeerCourse['members'],
): PeerForm {
  const out = fitForm(server.form, members);
  for (const c of cellsOf(members)) {
    const a = c.get(mine.form);
    const b = c.get(server.form);
    if (a === b || blankCell(a)) continue;
    const at = mine.touched[c.key] ?? 0;
    const onlyMine = c.get(mine.base) === b && at > server.submittedAt;
    if (blankCell(b) || onlyMine || at > server.at) c.set(out, a);
  }
  return out;
}

export function isBlank(form: PeerForm, members: PeerCourse['members']): boolean {
  return canon(form, members) === canon(emptyPeerForm(members), members);
}
export function sameForm(a: PeerForm, b: PeerForm | null, members: PeerCourse['members']): boolean {
  return b !== null && canon(a, members) === canon(b, members);
}

/** 還有幾項沒填：每個人三題＋一段印象（自己不用），加上最後兩題 */
export function missingCount(form: PeerForm, members: PeerCourse['members']): number {
  let n = 0;
  for (const m of members) {
    n += [0, 1, 2].filter((i) => (form.scores[m.name]?.[i] ?? null) === null).length;
    if (!m.self && !(form.notes[m.name] ?? '').trim()) n++;
  }
  if (!peerAnswersDone(form)) n += (form.role.trim() ? 0 : 1) + (form.thanks.trim() ? 0 : 1);
  return n;
}

const latestAt = (info: PeerCourse) => Math.max(info.draftAt ?? 0, info.submittedAt ?? 0);
/** 伺服器上最新的內容：草稿比較新就用草稿，不然用送出的 */
const latestForm = (info: PeerCourse) => (info.draft && (info.draftAt ?? 0) >= (info.submittedAt ?? 0) ? info.draft : (info.submitted ?? info.draft));

/** 送出之後組員有變：還缺新組員的部分（0＝沒有缺） */
export function missingAfterChange(info: PeerCourse): number {
  return info.submitted ? missingCount(info.submitted, info.members) : 0;
}

/** 上次填到哪一堂、哪一頁（手機切去別的 App 再回來時接著填） */
interface Place {
  course?: CourseId;
  page?: Partial<Record<CourseId, string>>;
}

export class PeerStore {
  data: PeerState | null = null;
  /** 第一次載入失敗的說明 */
  loadError: string | null = null;
  slots: Partial<Record<CourseId, Slot>> = {};
  /** 按過「開始填」 */
  started = false;
  course: CourseId | null = null;
  /** 正在填哪一頁（組員姓名，或最後兩題） */
  page: Partial<Record<CourseId, string>> = {};
  offset = 0;
  /** 剛按了「開始填」「修改」「接著填」：表單出現後焦點移到第一位組員的標題 */
  focusForm = false;

  private seq = 0;
  private stopped = false;
  private loading = false;
  private token: string;
  private name: string;
  private onChange: () => void;
  private onLogout: (msg: string) => void;

  constructor(opts: { token: string; name: string; onChange: () => void; onLogout: (msg: string) => void }) {
    this.token = opts.token;
    this.name = opts.name;
    this.onChange = opts.onChange;
    this.onLogout = opts.onLogout;
    const place = this.readPlace();
    this.course = place.course ?? null;
    this.page = place.page ?? {};
  }

  // ---------- 生命週期 ----------

  start(): () => void {
    const retry = setInterval(() => {
      if (!this.data) void this.refresh();
      this.flush();
    }, RETRY_MS);
    const poll = setInterval(() => {
      if (document.visibilityState !== 'hidden') void this.refresh();
    }, REFRESH_MS);
    const onOnline = () => {
      // 先看別台有沒有更新的內容，合併之後才存（refresh 完會 flush）
      void this.refresh();
      this.emit();
    };
    const onOffline = () => this.emit();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void this.refresh();
      else this.flush();
    };
    const onHide = () => this.flush();
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onHide);
    void this.refresh();
    return () => {
      // 登出：把還沒存的送出去；送不到也還留在這台裝置，下次登入會補存
      this.flush();
      this.stopped = true;
      clearInterval(retry);
      clearInterval(poll);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onHide);
    };
  }

  private emit() {
    if (!this.stopped) this.onChange();
  }
  private clock(): number {
    return Date.now() + this.offset;
  }

  // ---------- 這台裝置的草稿 ----------

  private localKey(c: CourseId): string {
    return `lab.peer:${this.name}:${c}`;
  }
  private readLocal(c: CourseId): LocalDraft | null {
    try {
      const v = JSON.parse(storageGet(this.localKey(c)) ?? 'null') as LocalDraft | null;
      return v && typeof v.at === 'number' && v.form && v.base && v.touched && Array.isArray(v.sent) ? v : null;
    } catch {
      return null;
    }
  }
  private writeLocal(c: CourseId) {
    const s = this.slots[c]!;
    storageSet(this.localKey(c), JSON.stringify(this.draftOf(s)));
  }
  private draftOf(s: Slot): LocalDraft {
    return { form: s.form, at: s.editedAt, sent: s.sent, seen: s.knownAt, base: s.base, touched: s.touched };
  }
  private readPlace(): Place {
    try {
      const v = JSON.parse(storageGet(`lab.peer:${this.name}`) ?? 'null') as Place | null;
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  }
  private writePlace() {
    storageSet(`lab.peer:${this.name}`, JSON.stringify({ course: this.course, page: this.page }));
  }

  // ---------- 讀取 ----------

  async refresh(): Promise<void> {
    if (this.stopped || this.loading) return;
    this.loading = true;
    const id = ++this.seq;
    try {
      const st = await rpc<PeerState>('lab_peer', { token: this.token });
      if (this.stopped) return;
      this.loadError = null;
      this.adopt(st, id);
    } catch (err) {
      if (this.stopped) return;
      if (this.sessionLost(err)) return;
      if (!this.data) this.loadError = (err as Error).message;
      this.emit();
    } finally {
      this.loading = false;
    }
  }

  private sessionLost(err: unknown): boolean {
    if (!(err instanceof ApiError) || err.code !== 'bad_session') return false;
    if (!this.stopped) this.onLogout(err.message);
    return true;
  }

  /** 採用伺服器的版本。正在改、正在存的課只更新截止時間之類的資訊，不動內容 */
  private adopt(st: PeerState, startedSeq: number, force?: CourseId) {
    const first = this.data === null;
    this.data = st;
    const next: Partial<Record<CourseId, Slot>> = {};
    for (const info of st.courses) {
      const c = info.course;
      const old = this.slots[c];
      if (!old || force === c) {
        next[c] = this.open(info);
        continue;
      }
      next[c] = old;
      // 這次查詢送出之後才存過檔：查到的可能是舊的
      if (startedSeq <= old.wroteSeq) continue;
      const newer = latestAt(info) !== old.knownAt;
      if (newer && old.dirty && !old.saving && !old.submitting) {
        this.merge(c, old, info);
        continue;
      }
      if (newer && !old.saving && !old.submitting) {
        const wasEditing = old.editing;
        next[c] = this.open(info);
        // 只是別的裝置改了草稿：正在修改的畫面不要跳回「已送出」
        if (wasEditing && info.submittedAt === old.info.submittedAt && info.submitted) next[c]!.editing = true;
        continue;
      }
      if (canon(emptyPeerForm(old.info.members), old.info.members) !== canon(emptyPeerForm(info.members), info.members)) {
        old.form = fitForm(old.form, info.members);
        if (missingAfterChange(info) > 0) old.editing = true;
      }
      old.info = info;
    }
    this.slots = next;
    const todo = (x: PeerCourse) => !x.submittedAt || missingAfterChange(x) > 0 || next[x.course]!.editing;
    const here = st.courses.find((x) => x.course === this.course);
    // 剛打開：接著上次那一堂；那一堂送出了（或沒有記錄）就看還沒送出的
    if (!here || (first && !todo(here))) this.course = (st.courses.find(todo) ?? here ?? st.courses[0])?.course ?? null;
    this.emit();
    this.flush();
  }

  /** 打開一堂課：伺服器上最新的內容，加上這台裝置還沒送到的 */
  private open(info: PeerCourse): Slot {
    const { members } = info;
    const server = fitForm(latestForm(info), members);
    let form = server;
    let dirty = false;
    let editedAt = 0;
    let touched: Touched = {};
    const local = this.readLocal(info.course);
    if (local) {
      form = this.combine(info, local);
      dirty = canon(form, members) !== canon(server, members);
      if (dirty) {
        editedAt = local.at;
        touched = local.touched;
      } else storageSet(this.localKey(info.course), null);
    }
    return {
      info,
      form,
      editing: missingAfterChange(info) > 0 || (info.submitted !== null && !sameForm(form, fitForm(info.submitted, members), members)),
      dirty,
      saving: false,
      submitting: false,
      failed: false,
      sent: [],
      knownAt: latestAt(info),
      base: server,
      touched,
      editedAt,
      rev: 0,
      wroteSeq: 0,
      timer: null,
      inflight: null,
    };
  }

  /** 這台裝置改過、還沒存到的內容，和伺服器上的內容合在一起 */
  private combine(info: PeerCourse, mine: LocalDraft): PeerForm {
    const { members } = info;
    const server = fitForm(latestForm(info), members);
    const form = fitForm(mine.form, members);
    // 伺服器沒有變，或伺服器上就是這台送過的（只是沒收到回應）：這台的比較新
    if (mine.seen === latestAt(info) || mine.sent.includes(canon(server, members))) return form;
    return mergeForms({ form, base: fitForm(mine.base, members), touched: mine.touched }, { form: server, at: latestAt(info), submittedAt: info.submittedAt ?? 0 }, members);
  }

  /** 別的裝置存了比較新的內容，這台也有還沒存到的：合併後再存一次 */
  private merge(c: CourseId, s: Slot, info: PeerCourse) {
    s.form = this.combine(info, this.draftOf(s));
    s.base = fitForm(latestForm(info), info.members);
    s.info = info;
    s.knownAt = latestAt(info);
    s.sent = [];
    s.rev++;
    s.dirty = canon(s.form, info.members) !== canon(s.base, info.members);
    if (missingAfterChange(info) > 0 || (info.submitted && !sameForm(s.form, fitForm(info.submitted, info.members), info.members))) s.editing = true;
    if (s.dirty) this.writeLocal(c);
    else storageSet(this.localKey(c), null);
  }

  /** 現在能不能填（伺服器時間） */
  isOpen(c: CourseId): boolean {
    const s = this.slots[c];
    const t = this.clock();
    return !!s && !!this.data && t >= this.data.openAt && t < s.info.closeAt;
  }

  // ---------- 改動與存檔 ----------

  update(c: CourseId, change: (form: PeerForm) => PeerForm) {
    const s = this.slots[c];
    if (!s || s.submitting || !this.isOpen(c)) return;
    const before = s.form;
    s.form = change(before);
    s.dirty = true;
    s.rev++;
    s.editedAt = this.clock();
    for (const cell of cellsOf(s.info.members)) if (cell.get(before) !== cell.get(s.form)) s.touched[cell.key] = s.editedAt;
    this.started = true;
    this.writeLocal(c);
    // 斷線時不用每打一個字就試一次，交給每 5 秒的重試
    if (!s.failed) this.schedule(c, DEBOUNCE_MS);
    this.emit();
  }

  private schedule(c: CourseId, ms: number) {
    const s = this.slots[c]!;
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => void this.save(c), ms);
  }

  /** 還沒存的馬上存 */
  flush() {
    for (const c of Object.keys(this.slots) as CourseId[]) if (this.slots[c]!.dirty) void this.save(c);
  }

  private save(c: CourseId): Promise<void> {
    const s = this.slots[c];
    if (!s) return Promise.resolve();
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    if (s.inflight) return s.inflight;
    if (!s.dirty || s.submitting || !this.isOpen(c)) return Promise.resolve();
    const job = this.send(c, s).finally(() => {
      s.inflight = null;
      saving.delete(job);
      // 存檔途中又改了
      if (s.dirty && !s.failed && !s.submitting) this.schedule(c, this.stopped ? 0 : DEBOUNCE_MS);
      this.emit();
    });
    s.inflight = job;
    saving.add(job);
    return job;
  }

  private async send(c: CourseId, s: Slot): Promise<void> {
    const { rev, form } = s;
    s.saving = true;
    s.sent = [...s.sent.slice(-4), canon(form, s.info.members)];
    this.writeLocal(c);
    this.emit();
    try {
      const r = await rpc<PeerDraftSaved>('lab_peer_draft', { token: this.token, course: c, form, base: s.knownAt });
      s.wroteSeq = ++this.seq;
      s.failed = false;
      if ('conflict' in r) {
        // 別的裝置存了比較新的：合併後再存（save 的 finally 會排下一次）
        const info = r.state.courses.find((x) => x.course === c);
        if (info) this.merge(c, s, info);
        return;
      }
      s.knownAt = r.draftAt;
      s.base = form;
      s.sent = [];
      s.info = { ...s.info, draft: form, draftAt: r.draftAt };
      if (s.rev === rev) {
        s.dirty = false;
        s.touched = {};
        storageSet(this.localKey(c), null);
      } else this.writeLocal(c);
    } catch (err) {
      s.failed = err instanceof ApiError && err.code !== 'network' ? 'server' : 'network';
      if (this.sessionLost(err)) return;
      // 時間剛好截止、名單改了：重新問一次現在的狀態
      if (err instanceof ApiError && err.status === 400) void this.refresh();
    } finally {
      s.saving = false;
    }
  }

  // ---------- 送出 ----------

  /** 送出；成功回傳 null，失敗回傳說明 */
  async submit(c: CourseId): Promise<string | null> {
    const s = this.slots[c];
    if (!s || s.submitting) return null;
    s.submitting = true;
    if (s.timer) clearTimeout(s.timer);
    s.timer = null;
    this.emit();
    // 等正在存的草稿存完：草稿比送出晚到的話，會變成「改過還沒重新送出」
    if (s.inflight) await s.inflight;
    try {
      const st = await rpc<PeerState>('lab_peer_submit', { token: this.token, course: c, form: s.form });
      storageSet(this.localKey(c), null);
      s.submitting = false;
      s.dirty = false;
      this.adopt(st, ++this.seq, c);
      this.slots[c]!.wroteSeq = ++this.seq;
      return null;
    } catch (err) {
      s.submitting = false;
      if (this.sessionLost(err)) return null;
      if (err instanceof ApiError && err.status === 400) void this.refresh();
      this.emit();
      return err instanceof ApiError && err.code === 'network' ? '沒有網路，還沒送出，等一下再按一次' : (err as Error).message;
    }
  }

  // ---------- 畫面操作 ----------

  startFilling() {
    this.started = true;
    this.focusForm = true;
    this.emit();
  }
  /** focus：從別的按鈕過來（不是課程分頁），焦點要移到表單 */
  choose(c: CourseId, focus = false) {
    this.course = c;
    this.focusForm = focus;
    this.writePlace();
    this.emit();
  }
  goto(c: CourseId, page: string) {
    this.page = { ...this.page, [c]: page };
    this.writePlace();
    this.emit();
  }
  /** 已送出 → 打開來改 */
  edit(c: CourseId) {
    const s = this.slots[c];
    if (!s) return;
    s.editing = true;
    this.focusForm = true;
    this.goto(c, s.info.members[0].name);
  }
  /** 不改了：回到上一次送出的內容 */
  revert(c: CourseId) {
    const s = this.slots[c];
    if (!s || !s.info.submitted) return;
    const back = fitForm(s.info.submitted, s.info.members);
    if (s.dirty || !sameForm(s.form, back, s.info.members)) this.update(c, () => back);
    s.editing = false;
    this.emit();
  }

  status(c: CourseId): SaveStatus {
    const s = this.slots[c];
    if (!s) return 'idle';
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (s.dirty && (offline || s.failed === 'network')) return 'offline';
    if (s.dirty && s.failed) return 'error';
    if (s.dirty || s.saving) return 'saving';
    return isBlank(s.form, s.info.members) ? 'idle' : 'saved';
  }
}

export interface PeerApi {
  store: PeerStore;
  /** 還能填、但還沒送出的課有幾堂 */
  todo: number;
  /** 改過但還沒重新送出 */
  unsent: boolean;
  /** 送出之後組員有變，新組員還沒填 */
  changed: boolean;
}

/** 登入期間一直存在，不隨分頁切換消失 */
export function usePeer(token: string, live: Live, pub: PublicState, now: number, onLogout: (msg?: string) => void): PeerApi {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const logout = useRef(onLogout);
  logout.current = onLogout;
  const ref = useRef<PeerStore | null>(null);
  if (!ref.current) {
    ref.current = new PeerStore({ token, name: live.me!.name, onChange: () => tick(0), onLogout: (msg) => logout.current(msg) });
  }
  const store = ref.current;
  store.offset = live.offset;
  useEffect(() => store.start(), [store]);

  // 助教改了時間、剛好開放或截止：重新問一次
  const openKey = store.data ? store.data.courses.map((c) => (now >= store.data!.openAt ? 1 : 0) + (now >= (store.slots[c.course]?.info.closeAt ?? 0) ? 1 : 0)).join() : '';
  const eventKey = `${pub.event.peerOpenAt}|${pub.event.peerCloseAt}|${pub.event.startAt.wed}|${pub.courses.wed.phase}|${pub.courses.thu.phase}`;
  const seen = useRef({ openKey: '', eventKey });
  useEffect(() => {
    const prev = seen.current;
    seen.current = { openKey, eventKey };
    if ((prev.openKey !== '' && prev.openKey !== openKey) || prev.eventKey !== eventKey) void store.refresh();
  }, [openKey, eventKey]);

  let todo = 0;
  let unsent = false;
  let changed = false;
  for (const c of store.data?.courses ?? []) {
    const s = store.slots[c.course];
    if (!s || !store.data || now < store.data.openAt || now >= s.info.closeAt) continue;
    if (s.info.submittedAt === null) todo++;
    else if (missingAfterChange(s.info) > 0) changed = true;
    else if (s.editing && !sameForm(s.form, s.info.submitted, s.info.members)) unsent = true;
  }
  return { store, todo, unsent, changed };
}
