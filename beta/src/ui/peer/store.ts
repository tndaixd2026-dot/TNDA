// 互評的資料與自動存檔。放在分頁之外（Home.tsx 的 StudentPages），切到投資再回來、斷網、關掉分頁都不會掉資料。
//
// 每次改動馬上寫進這台裝置（localStorage），停手 0.8 秒後送到伺服器；送不出去就每 5 秒、恢復連線時再試。
// 打開時從「伺服器草稿、這台裝置還沒送到的草稿、已送出的版本」取最新的。
import { useEffect, useReducer, useRef } from 'preact/hooks';
import { emptyPeerForm, peerAnswersDone, type PeerCourse, type PeerForm, type PeerState } from '../../../shared/score.ts';
import type { CourseId, PublicState } from '../../../shared/types.ts';
import { ApiError, rpc, storageGet, storageSet, type Live } from '../../api.ts';

const DEBOUNCE_MS = 800;
const RETRY_MS = 5_000;
const REFRESH_MS = 20_000;

/** 這台裝置上還沒送到伺服器的草稿 */
interface LocalDraft {
  form: PeerForm;
  /** 最後一次改動（伺服器時間） */
  at: number;
  /** 最後一次試著送出去的內容：伺服器上若剛好是這一份，代表只是沒收到回應，這台的比較新 */
  sent: string | null;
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
  sent: string | null;
  /** 看過的最新一次伺服器版本（草稿或送出）的時間 */
  knownAt: number;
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
      this.flush();
      void this.refresh();
      this.emit();
    };
    const onOffline = () => this.emit();
    const onVisibility = () => {
      this.flush();
      if (document.visibilityState === 'visible') void this.refresh();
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
      return v && typeof v.at === 'number' && v.form && typeof v.form === 'object' ? v : null;
    } catch {
      return null;
    }
  }
  private writeLocal(c: CourseId) {
    const s = this.slots[c]!;
    const draft: LocalDraft = { form: s.form, at: s.editedAt, sent: s.sent };
    storageSet(this.localKey(c), JSON.stringify(draft));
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
      const busy = old.dirty || old.saving || old.submitting;
      if (!busy && latestAt(info) !== old.knownAt) {
        const wasEditing = old.editing;
        next[c] = this.open(info);
        // 只是別的裝置改了草稿：正在修改的畫面不要跳回「已送出」
        if (wasEditing && info.submittedAt === old.info.submittedAt && info.submitted) next[c]!.editing = true;
        continue;
      }
      if (canon(emptyPeerForm(old.info.members), old.info.members) !== canon(emptyPeerForm(info.members), info.members)) {
        old.form = fitForm(old.form, info.members);
      }
      old.info = info;
    }
    this.slots = next;
    if (!this.course || !next[this.course]) {
      // 先看還沒送出的課
      const first = st.courses.find((x) => !x.submittedAt) ?? st.courses[0];
      this.course = first ? first.course : null;
    }
    this.emit();
    this.flush();
  }

  /** 決定從哪一份開始：伺服器草稿、這台裝置沒送到的、已送出的，取最新的 */
  private open(info: PeerCourse): Slot {
    const { members } = info;
    const server = info.draftAt !== null && (info.draftAt ?? 0) >= (info.submittedAt ?? 0) ? info.draft : info.submitted;
    let form = fitForm(server ?? info.draft, members);
    let dirty = false;
    let editedAt = 0;
    const local = this.readLocal(info.course);
    if (local) {
      const mine = fitForm(local.form, members);
      const lostReply = local.sent !== null && server !== null && local.sent === canon(form, members);
      if ((local.at > latestAt(info) || lostReply) && canon(mine, members) !== canon(form, members)) {
        form = mine;
        dirty = true;
        editedAt = local.at;
      } else {
        storageSet(this.localKey(info.course), null);
      }
    }
    return {
      info,
      form,
      editing: info.submitted !== null && !sameForm(form, fitForm(info.submitted, members), members),
      dirty,
      saving: false,
      submitting: false,
      failed: false,
      sent: null,
      knownAt: latestAt(info),
      editedAt,
      rev: 0,
      wroteSeq: 0,
      timer: null,
      inflight: null,
    };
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
    s.form = change(s.form);
    s.dirty = true;
    s.rev++;
    s.editedAt = this.clock();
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
    s.inflight = this.send(c, s).finally(() => {
      s.inflight = null;
      // 存檔途中又改了
      if (s.dirty && !s.failed && !s.submitting) this.schedule(c, this.stopped ? 0 : DEBOUNCE_MS);
      this.emit();
    });
    return s.inflight;
  }

  private async send(c: CourseId, s: Slot): Promise<void> {
    const { rev, form } = s;
    s.saving = true;
    s.sent = canon(form, s.info.members);
    this.writeLocal(c);
    this.emit();
    try {
      const r = await rpc<{ course: CourseId; draftAt: number }>('lab_peer_draft', { token: this.token, course: c, form });
      s.wroteSeq = ++this.seq;
      s.knownAt = r.draftAt;
      s.info = { ...s.info, draft: form, draftAt: r.draftAt };
      s.failed = false;
      if (s.rev === rev) {
        s.dirty = false;
        storageSet(this.localKey(c), null);
      }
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
    this.emit();
  }
  choose(c: CourseId) {
    this.course = c;
    this.emit();
  }
  goto(c: CourseId, page: string) {
    this.page = { ...this.page, [c]: page };
    this.emit();
  }
  /** 已送出 → 打開來改 */
  edit(c: CourseId) {
    const s = this.slots[c];
    if (!s) return;
    s.editing = true;
    this.page = { ...this.page, [c]: s.info.members[0].name };
    this.emit();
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
  for (const c of store.data?.courses ?? []) {
    const s = store.slots[c.course];
    if (!s || !store.data || now < store.data.openAt || now >= s.info.closeAt) continue;
    if (s.info.submittedAt === null) todo++;
    else if (s.editing && !sameForm(s.form, s.info.submitted, s.info.members)) unsent = true;
  }
  return { store, todo, unsent };
}
