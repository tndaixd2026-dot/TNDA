// 評分系統共用的規則、型別與時間計算。資料庫（supabase/score.sql）才是權威，這裡只負責顯示與即時預覽。
import type { CourseId } from './types.ts';

// ---------- 業師評分 ----------

export type ScoreItem = 'creative' | 'visual' | 'experience';
export type GradeLetter = 'A' | 'B' | 'C' | 'D' | 'F';

/** 按一下等級會填進去的分數；之後可以 ±1 或直接輸入 */
export const GRADES: readonly { letter: GradeLetter; value: number }[] = [
  { letter: 'A', value: 95 },
  { letter: 'B', value: 85 },
  { letter: 'C', value: 75 },
  { letter: 'D', value: 65 },
  { letter: 'F', value: 50 },
];

export interface Criterion {
  key: ScoreItem;
  label: string;
  /** 十分之幾：3、3、4（用整數算，避免 0.1 + 0.2 的誤差） */
  tenths: number;
  notes: Record<GradeLetter, string>;
}
export const CRITERIA: readonly Criterion[] = [
  { key: 'creative', label: '創意', tenths: 3, notes: { A: '沒看過的點子', B: '有新意', C: '常見但合理', D: '想法模糊', F: '看不出想法' } },
  { key: 'visual', label: '視覺', tenths: 3, notes: { A: '有自己的風格', B: '整體一致', C: '有些不一致', D: '粗糙', F: '沒完成' } },
  { key: 'experience', label: '體驗設計', tenths: 4, notes: { A: '一看就會玩', B: '玩得順', C: '要人教才會', D: '常卡住', F: '無法體驗' } },
];

/** 分數落在哪個等級（用來標示按鈕）：90 以上 A、80 以上 B、70 以上 C、60 以上 D、其他 F */
export function gradeOf(value: number): GradeLetter {
  if (value >= 90) return 'A';
  if (value >= 80) return 'B';
  if (value >= 70) return 'C';
  if (value >= 60) return 'D';
  return 'F';
}

export interface ScoreValues {
  creative: number | null;
  visual: number | null;
  experience: number | null;
}
export interface Score extends ScoreValues {
  total: number | null;
  at: number;
}
export const EMPTY_SCORE: ScoreValues = { creative: null, visual: null, experience: null };

/** 加權總分；三項沒評完是 null（不能當成 0 分） */
export function weightedTotal(s: ScoreValues | undefined): number | null {
  if (!s || s.creative === null || s.visual === null || s.experience === null) return null;
  return (s.creative * 3 + s.visual * 3 + s.experience * 4) / 10;
}
/** 還有幾項沒評 */
export function missingItems(s: ScoreValues | undefined): number {
  return s ? CRITERIA.filter((c) => s[c.key] === null).length : CRITERIA.length;
}
/** 分數顯示到小數 1 位；沒有分數顯示「未評」 */
export function scoreText(v: number | null | undefined, empty = '未評'): string {
  return v === null || v === undefined ? empty : (Math.round((v + Number.EPSILON) * 10) / 10).toFixed(1);
}
/** 使用者輸入的分數 → 0～100 的整數；空字串回傳 null；格式不對回傳 undefined */
export function parseScoreInput(text: string): number | null | undefined {
  const s = text.normalize('NFKC').trim();
  if (s === '') return null;
  if (!/^\d{1,3}$/.test(s)) return undefined;
  const n = Number(s);
  return n <= 100 ? n : undefined;
}

export interface JudgeCourse {
  course: CourseId;
  /** 屬於這堂課（分數算進學期成績） */
  home: boolean;
  /** 這一場參與評審 */
  judging: boolean;
  reopened: boolean;
  canEdit: boolean;
  /** 上台順序 */
  order: string[];
  scores: Record<string, Score>;
}
export interface JudgeState {
  name: string;
  /** 正式評分開始的時間（毫秒），還在彩排是 0。存分數時帶回去，彩排時沒送出的分數就不會混進正式成績 */
  round: number;
  courses: Record<CourseId, JudgeCourse>;
}
/** lab_judge_save 的回應 */
export interface JudgeSaved {
  course: CourseId;
  group: string;
  score: Score;
  /** 這一筆比伺服器上的還舊（另一台裝置後來改過），沒有存；score 是現在的分數 */
  stale?: boolean;
}

export type MaterialKind = 'deck' | 'work' | 'home' | 'feedback';
export const MATERIAL_LABEL: Record<MaterialKind, string> = { deck: '作品簡報', work: '作品', home: '過去作業', feedback: '過去回饋' };
export interface Material {
  id: number;
  kind: MaterialKind;
  title: string;
  /** 空字串或 https:// 開頭 */
  url: string;
  body: string;
}
export type PeerTriple = [number, number, number];

/** lab_judge_group：業師看某一組（互評不寫是誰寫的） */
export interface JudgeGroup {
  course: CourseId;
  group: string;
  /** 互評有沒有算進學期成績（只有跨域） */
  counted: boolean;
  members: {
    name: string;
    submitted: boolean;
    /** 幾位組員評了這個人／一共幾位組員 */
    raters: number;
    mates: number;
    peer: PeerTriple | null;
    self: PeerTriple | null;
    role: string;
    notes: string[];
  }[];
  /** 最想感謝或最想改善的一件事（不標名） */
  thanks: string[];
  materials: Material[];
}

// ---------- 學生互評 ----------

export const PEER_ITEMS: readonly { label: string; hint: string }[] = [
  { label: '參與度', hint: '有來開會、有出現在該出現的時候' },
  { label: '討論積極性', hint: '會提想法，也會聽別人說' },
  { label: '說到做到', hint: '答應的事情有做完、有準時' },
];
/** 1～5 分的說明 */
export const PEER_SCALE = ['很少', '偶爾', '有時', '常常', '總是'] as const;
export const PEER_ROLE_Q = '你在組裡主要負責什麼？';
export const PEER_THANKS_Q = '合作過程中，最想感謝或最想改善的一件事？';
export const PEER_TEXT_MAX = 1000;

export interface PeerForm {
  /** 姓名 → 三項分數（還沒填的是 null）；包含自己 */
  scores: Record<string, (number | null)[]>;
  /** 姓名 → 一段印象；不含自己 */
  notes: Record<string, string>;
  role: string;
  thanks: string;
}
export interface PeerCourse {
  course: CourseId;
  group: string;
  counted: boolean;
  /** 自己排第一個 */
  members: { name: string; self: boolean }[];
  canEdit: boolean;
  closeAt: number;
  extended: boolean;
  draft: PeerForm | null;
  draftAt: number | null;
  submitted: PeerForm | null;
  submittedAt: number | null;
}
/** lab_peer_draft：conflict＝伺服器上有比 base 更新的內容，這次沒有存，state 是現在的樣子 */
export type PeerDraftSaved = { course: CourseId; draftAt: number } | { conflict: true; state: PeerState };
export interface PeerState {
  openAt: number;
  closeAt: number;
  now: number;
  courses: PeerCourse[];
}

export function emptyPeerForm(members: PeerCourse['members']): PeerForm {
  const form: PeerForm = { scores: {}, notes: {}, role: '', thanks: '' };
  for (const m of members) {
    form.scores[m.name] = [null, null, null];
    if (!m.self) form.notes[m.name] = '';
  }
  return form;
}
/** 這個人的部分填完了沒（自己不用寫印象） */
export function peerPersonDone(form: PeerForm, member: { name: string; self: boolean }): boolean {
  const s = form.scores[member.name];
  return !!s && s.length === 3 && s.every((v) => v !== null) && (member.self || (form.notes[member.name] ?? '').trim() !== '');
}
export function peerAnswersDone(form: PeerForm): boolean {
  return form.role.trim() !== '' && form.thanks.trim() !== '';
}

// ---------- 助教後台 ----------

export interface AdminJudge {
  name: string;
  hasPassword: boolean;
  /** 登入過 */
  loggedIn: boolean;
  courses: Record<CourseId, { home: boolean; judging: boolean; reopened: boolean; done: number }>;
}
export interface AdminScoreGroup {
  group: string;
  /** 天使投資獎：參與評審的業師平均（還沒有人評完是 null） */
  angelAvg: number | null;
  angelN: number;
  /** 學期成績：其中屬於這堂課的業師平均 */
  semAvg: number | null;
  semN: number;
  /** 業師姓名 → 分數 */
  cells: Record<string, Score>;
}
export interface AdminScoreCourse {
  phase: 'pending' | 'open' | 'dark' | 'closed';
  /** 參與評審的業師人數 */
  judges: number;
  /** 依上台順序 */
  groups: AdminScoreGroup[];
  missing: { name: string; groups: string[]; items: number }[];
  /** 目前最高分（可能同分好幾組） */
  leaders: string[];
  canConfirm: boolean;
  /** 現在的得獎組（確認的或手動選的） */
  angel: string[];
  confirmedAt: number | null;
}
export interface AdminScoring {
  now: number;
  officialAt: number | null;
  /** 還沒按「開始正式評分」時已經有幾筆分數（彩排留下的）；開始之後是 0 */
  rehearsal: number;
  judges: AdminJudge[];
  courses: Record<CourseId, AdminScoreCourse>;
}
/** 互評填到哪裡。送出過的看送出的版本，還沒送出的看草稿；項數和學生看到的「還有 N 項」一樣 */
export interface PeerProgress {
  total: number;
  left: number;
  /** 還沒填完的人（自己排第一個） */
  people: string[];
  /** 最後兩題還有幾題 */
  ends: number;
}
export interface AdminPeerStudent {
  name: string;
  group: string;
  submittedAt: number | null;
  draftAt: number | null;
  extendUntil: number | null;
  raters: number;
  mates: number;
  peer: PeerTriple | null;
  self: PeerTriple | null;
  /** 系統算的 60～100；沒人評是 null */
  score: number | null;
  adjusted: number | null;
  reason: string | null;
  progress: PeerProgress;
}
export interface AdminPeer {
  openAt: number;
  closeAt: number;
  now: number;
  courses: Record<CourseId, AdminPeerStudent[]>;
}
export interface PeerRawForm {
  rater: string;
  group: string;
  submittedAt: number;
  role: string;
  thanks: string;
  items: { target: string; self: boolean; scores: PeerTriple; note: string }[];
}
export type AdminMaterials = Record<CourseId, { group: string; items: Material[] }[]>;
export interface ExtraGrade {
  attendance: number | null;
  homework: number | null;
  personal: number | null;
}
/** lab_admin_export */
export interface ExportData {
  at: number;
  scoring: AdminScoring;
  peer: AdminPeer;
  raw: Record<CourseId, PeerRawForm[]>;
  extra: Record<CourseId, Record<string, ExtraGrade>>;
}

// ---------- 當天時間 ----------

export interface EventInfo {
  slotMin: number;
  startAt: Record<CourseId, number | null>;
  /** 中場休息、最後一組結束（助教沒改就照上台順序算） */
  breakAt: number | null;
  endAt: number | null;
  orders: Record<CourseId, string[]>;
  peerOpenAt: number;
  peerCloseAt: number;
  /** 道具擺位還在收（資料送出那一刻；之後用 placementCloseAt 對時鐘） */
  placementOpen: boolean;
  /** 道具擺位的截止時間；沒有設定是 null */
  placementCloseAt: number | null;
  /** 最後一次有人存道具擺位的時間；還沒有人存是 0 */
  placementAt: number;
  /** 中場休息時電視要不要播 3D 場景（後台開關） */
  tvScene: boolean;
  /** 電視用的 3D 場景的更新時間；關掉或還沒放上去是 null */
  tvPage: number | null;
  /** 測試版：後台有「切換情境」 */
  test: boolean;
}

/** 某組預定上台的時間 */
export function slotOf(ev: EventInfo, course: CourseId, group: string): { from: number; to: number } | null {
  const i = ev.orders[course].indexOf(group);
  const start = ev.startAt[course];
  if (i < 0 || start === null) return null;
  const ms = ev.slotMin * 60_000;
  return { from: start + i * ms, to: start + (i + 1) * ms };
}

export interface NextMark {
  kind: 'start' | 'break' | 'end' | 'over';
  label: string;
  at: number;
  leftMs: number;
}
/** 上方的倒數：開始前 → 距離中場休息 → 距離最後一組結束 */
export function nextMark(ev: EventInfo, now: number): NextMark | null {
  const start = ev.startAt.wed;
  if (start !== null && now < start) return { kind: 'start', label: '距離開始', at: start, leftMs: start - now };
  if (ev.breakAt !== null && now < ev.breakAt) return { kind: 'break', label: '距離中場休息', at: ev.breakAt, leftMs: ev.breakAt - now };
  if (ev.endAt !== null && now < ev.endAt) return { kind: 'end', label: '距離最後一組結束', at: ev.endAt, leftMs: ev.endAt - now };
  return ev.endAt !== null ? { kind: 'over', label: '全部結束', at: ev.endAt, leftMs: 0 } : null;
}

/** 長倒數：1 小時以上「1 時 05 分」、一天以上「13 天」、其他「04:59」 */
export function longCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  if (total >= 86_400) return `${Math.floor(total / 86_400)} 天 ${Math.floor((total % 86_400) / 3600)} 時`;
  if (total >= 3600) return `${Math.floor(total / 3600)} 時 ${String(Math.floor((total % 3600) / 60)).padStart(2, '0')} 分`;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** 台灣時間的日期時間：「1/12 23:59」（不受裝置時區影響） */
export function taipeiDateTime(t: number): string {
  const d = new Date(t + 8 * 3600_000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}
export function taipeiTime(t: number): string {
  return taipeiDateTime(t).split(' ')[1];
}
