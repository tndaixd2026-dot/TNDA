// 期末成績的 Excel：把後台的資料整理成 6 張工作表；另外處理「貼上其他成績」和台灣時間的輸入框。
// 都是純函式。分數照資料庫給的原值，不先四捨五入（顯示幾位小數交給 Excel 的格式）。
import { COURSE_CSV_LABEL, groupNumber, nameKey, normalizeName } from './roster.ts';
import { weightedTotal, type AdminPeerStudent, type ExportData, type ExtraGrade } from './score.ts';
import { COURSE_IDS, type CourseId, type RosterEntry } from './types.ts';
import { excelTaipeiDate, type XlsxCell, type XlsxSheet } from './xlsx.ts';

/** 成績表上的課名 */
export const COURSE_GRADE_LABEL: Record<CourseId, string> = { wed: 'VSAI', thu: '跨域' };
const courseCell = (c: CourseId) => `${COURSE_CSV_LABEL[c]} ${COURSE_GRADE_LABEL[c]}`;

export const TODO_TEXT = '待補';
const NOT_SCORED = '未評';
const yesNo = (v: boolean) => (v ? '是' : '否');
const timeCell = (t: number | null | undefined): XlsxCell => (t === null || t === undefined ? null : { v: excelTaipeiDate(t), fmt: 'datetime' });

/** 四捨五入到小數第 2 位（比同分用，和資料庫的 round(avg, 2) 一致；先收掉 86.025 這類浮點誤差） */
export function round2(v: number): number {
  return Math.round(Number((v * 100).toFixed(6))) / 100;
}

/** 某堂課的學生，依組號、名單順序 */
export function courseRoster(roster: readonly RosterEntry[], course: CourseId): RosterEntry[] {
  const num = (g: string) => groupNumber(g) ?? Number.MAX_SAFE_INTEGER;
  return roster
    .map((r, i) => ({ r, i }))
    .filter((x) => x.r.course === course)
    .sort((a, b) => num(a.r.group) - num(b.r.group) || (a.r.group < b.r.group ? -1 : a.r.group > b.r.group ? 1 : 0) || a.i - b.i)
    .map((x) => x.r);
}

/** 這組的學期成績平均（只算屬於這堂課的業師）；還沒有就是 null */
function semesterAvg(d: ExportData, course: CourseId, group: string): number | null {
  return d.scoring.courses[course].groups.find((g) => g.group === group)?.semAvg ?? null;
}
/** 互評採用的分數：助教調整過就用調整後的 */
export function adoptedPeer(s: AdminPeerStudent | undefined): number | null {
  return s ? (s.adjusted ?? s.score) : null;
}

const WEIGHTS: Record<CourseId, [number, number, number]> = { wed: [0.25, 0.25, 0.5], thu: [0.3, 0.4, 0.3] };

/** 一位學生的三項成績，順序和工作表的欄位相同 */
export function semesterParts(d: ExportData, r: RosterEntry): [number | null, number | null, number | null] {
  const x = d.extra[r.course][r.name];
  const project = semesterAvg(d, r.course, r.group);
  if (r.course === 'wed') return [x?.attendance ?? null, x?.homework ?? null, project];
  return [x?.personal ?? null, project, adoptedPeer(d.peer.courses.thu.find((s) => s.name === r.name))];
}

function semesterSheet(d: ExportData, roster: readonly RosterEntry[], course: CourseId): XlsxSheet {
  const w = WEIGHTS[course];
  const heads = course === 'wed' ? ['出缺席 25%', '作業 25%', '期末專題 50%'] : ['個人 30%', '團隊 40%', '自評互評 30%'];
  return {
    name: `${COURSE_GRADE_LABEL[course]} 學期成績`,
    columns: [
      { header: '姓名', width: 14 },
      { header: '組別', width: 30 },
      ...heads.map((header) => ({ header, width: 15, fmt: '0.0' as const })),
      { header: '總分', width: 12, fmt: '0.0' },
    ],
    rows: courseRoster(roster, course).map((r, i) => {
      const parts = semesterParts(d, r);
      const n = i + 2;
      const total = parts.some((p) => p === null) ? TODO_TEXT : parts.reduce<number>((sum, p, k) => sum + (p as number) * w[k], 0);
      return [
        r.name,
        r.group,
        ...parts,
        { f: `IF(COUNT(C${n}:E${n})=3,C${n}*${w[0]}+D${n}*${w[1]}+E${n}*${w[2]},"${TODO_TEXT}")`, v: total, bold: true },
      ];
    }),
  };
}

function rawScoreSheet(d: ExportData): XlsxSheet {
  const rows: XlsxCell[][] = [];
  for (const c of COURSE_IDS) {
    for (const g of d.scoring.courses[c].groups) {
      for (const j of d.scoring.judges) {
        const s = g.cells[j.name];
        const n = rows.length + 2;
        const role = j.courses?.[c];
        rows.push([
          courseCell(c),
          g.group,
          j.name,
          yesNo(role?.home ?? false),
          yesNo(role?.judging ?? false),
          s?.creative ?? NOT_SCORED,
          s?.visual ?? NOT_SCORED,
          s?.experience ?? NOT_SCORED,
          { f: `IF(COUNT(F${n}:H${n})=3,F${n}*0.3+G${n}*0.3+H${n}*0.4,"${NOT_SCORED}")`, v: weightedTotal(s) ?? NOT_SCORED },
          timeCell(s?.at),
        ]);
      }
    }
  }
  return {
    name: '業師原始分數',
    columns: [
      { header: '課堂', width: 12 },
      { header: '組別', width: 30 },
      { header: '業師', width: 14 },
      { header: '屬於這堂課', width: 13 },
      { header: '參與評審', width: 11 },
      { header: '創意 30%', width: 11, fmt: '0' },
      { header: '視覺 30%', width: 11, fmt: '0' },
      { header: '體驗設計 40%', width: 15, fmt: '0' },
      { header: '加權總分', width: 12, fmt: '0.0' },
      { header: '最後修改時間（台灣時間）', width: 20, fmt: 'datetime' },
    ],
    rows,
  };
}

/** 名次：平均到小數第 2 位相同就是同名次，後面的名次往後跳（1、1、3） */
export function angelRanks(avgs: readonly (number | null)[]): (number | null)[] {
  const vals = avgs.map((v) => (v === null ? null : round2(v)));
  return vals.map((v) => (v === null ? null : 1 + vals.filter((x) => x !== null && x > v).length));
}

function angelSheet(d: ExportData): XlsxSheet {
  const rows: XlsxCell[][] = [];
  for (const c of COURSE_IDS) {
    const co = d.scoring.courses[c];
    const ranks = angelRanks(co.groups.map((g) => g.angelAvg));
    const list = co.groups.map((g, i) => ({ g, rank: ranks[i] }));
    // 依名次排；還沒有分數的放最後
    list.sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
    for (const { g, rank } of list) {
      rows.push([courseCell(c), g.group, g.angelAvg ?? NOT_SCORED, g.angelAvg === null ? NOT_SCORED : g.angelN, rank, co.angel.includes(g.group) ? '是' : null]);
    }
  }
  return {
    name: '天使投資獎',
    columns: [
      { header: '課堂', width: 12 },
      { header: '組別', width: 30 },
      { header: '平均', width: 11, fmt: '0.00' },
      { header: '幾位業師', width: 11, fmt: '0' },
      { header: '名次', width: 9, fmt: '0' },
      { header: '確認得獎', width: 11 },
    ],
    rows,
  };
}

function peerRawSheet(d: ExportData): XlsxSheet {
  const rows: XlsxCell[][] = [];
  for (const c of COURSE_IDS) {
    for (const f of d.raw[c]) {
      const items = f.items.length ? f.items : [null];
      items.forEach((it, i) => {
        rows.push([
          courseCell(c),
          f.group,
          f.rater,
          it ? it.target : null,
          it ? yesNo(it.self) : null,
          it ? it.scores[0] : null,
          it ? it.scores[1] : null,
          it ? it.scores[2] : null,
          it ? it.note : null,
          // 兩題問答一個人只有一份：放在他的第一列（自評那一列）
          i === 0 ? f.role : null,
          i === 0 ? f.thanks : null,
          timeCell(f.submittedAt),
        ]);
      });
    }
  }
  return {
    name: '互評原始資料',
    columns: [
      { header: '課堂', width: 12 },
      { header: '組別', width: 28 },
      { header: '填寫人', width: 12 },
      { header: '對象', width: 12 },
      { header: '是否自評', width: 11 },
      { header: '參與度', width: 10, fmt: '0' },
      { header: '討論積極性', width: 13, fmt: '0' },
      { header: '說到做到', width: 11, fmt: '0' },
      { header: '印象', width: 44, wrap: true },
      { header: '主要負責什麼', width: 34, wrap: true },
      { header: '最想感謝或改善', width: 44, wrap: true },
      { header: '送出時間（台灣時間）', width: 20, fmt: 'datetime' },
    ],
    rows,
  };
}

function peerScoreSheet(d: ExportData, roster: readonly RosterEntry[]): XlsxSheet {
  const rows: XlsxCell[][] = [];
  for (const c of COURSE_IDS) {
    const byName = new Map(d.peer.courses[c].map((s) => [s.name, s]));
    for (const r of courseRoster(roster, c)) {
      const s = byName.get(r.name);
      const n = rows.length + 2;
      rows.push([
        courseCell(c),
        r.group,
        r.name,
        s && s.raters > 0 ? s.raters : NOT_SCORED,
        s?.peer?.[0] ?? null,
        s?.peer?.[1] ?? null,
        s?.peer?.[2] ?? null,
        s?.score ?? null,
        s?.adjusted ?? null,
        s?.reason ?? null,
        { f: `IF(ISNUMBER(I${n}),I${n},IF(ISNUMBER(H${n}),H${n},"${TODO_TEXT}"))`, v: adoptedPeer(s) ?? TODO_TEXT, bold: true },
        yesNo(c === 'thu'),
      ]);
    }
  }
  return {
    name: '互評成績',
    columns: [
      { header: '課堂', width: 12 },
      { header: '組別', width: 28 },
      { header: '姓名', width: 12 },
      { header: '幾人評', width: 10, fmt: '0' },
      { header: '參與度', width: 10, fmt: '0.00' },
      { header: '討論積極性', width: 13, fmt: '0.00' },
      { header: '說到做到', width: 11, fmt: '0.00' },
      { header: '系統分數', width: 11, fmt: '0.0' },
      { header: '調整後', width: 10, fmt: '0.0' },
      { header: '調整原因', width: 32, wrap: true },
      { header: '採用分數', width: 11, fmt: '0.0' },
      { header: '計入學期成績', width: 14 },
    ],
    rows,
  };
}

export function exportSheets(d: ExportData, roster: readonly RosterEntry[]): XlsxSheet[] {
  return [semesterSheet(d, roster, 'wed'), semesterSheet(d, roster, 'thu'), rawScoreSheet(d), angelSheet(d), peerRawSheet(d), peerScoreSheet(d, roster)];
}

// ---------- 還缺什麼 ----------

export interface ExportGap {
  /** 例如「2 位沒有作業分數」 */
  text: string;
  /** 是誰（姓名或組別） */
  who: string[];
}
/** 下載前先列出這堂課還缺的東西；空陣列＝都齊了 */
export function exportGaps(d: ExportData, roster: readonly RosterEntry[], course: CourseId): ExportGap[] {
  const list = courseRoster(roster, course);
  const gaps: ExportGap[] = [];
  const need = (label: string, pick: (r: RosterEntry) => number | null) => {
    const who = list.filter((r) => pick(r) === null).map((r) => r.name);
    if (who.length) gaps.push({ text: `${who.length} 位沒有${label}`, who });
  };
  if (course === 'wed') {
    need('出缺席分數', (r) => semesterParts(d, r)[0]);
    need('作業分數', (r) => semesterParts(d, r)[1]);
  } else {
    need('個人分數', (r) => semesterParts(d, r)[0]);
    need('互評成績', (r) => semesterParts(d, r)[2]);
  }
  const co = d.scoring.courses[course];
  if (co.missing.length) gaps.push({ text: `${co.missing.length} 位業師沒評完`, who: co.missing.map((m) => `${m.name}（差 ${m.groups.length} 組）`) });
  const noProject = co.groups.filter((g) => g.semAvg === null).map((g) => g.group);
  if (noProject.length) gaps.push({ text: `${noProject.length} 組還沒有${course === 'wed' ? '期末專題' : '團隊'}分數`, who: noProject });
  if (co.groups.length && co.angel.length === 0) gaps.push({ text: '天使投資獎還沒確認', who: [] });
  return gaps;
}

/** 「期末提報成績_20270114-1830.xlsx」（台灣時間） */
export function exportFileName(at: number): string {
  const [date, time] = toTaipeiInput(at).split('T');
  return `期末提報成績_${date.replace(/-/g, '')}-${time.replace(':', '')}.xlsx`;
}

// ---------- 貼上其他成績 ----------

export type GradeField = keyof ExtraGrade;
export const GRADE_FIELDS: Record<CourseId, readonly { key: GradeField; label: string }[]> = {
  wed: [
    { key: 'attendance', label: '出缺席' },
    { key: 'homework', label: '作業' },
  ],
  thu: [{ key: 'personal', label: '個人' }],
};
const FIELD_WORDS: Record<GradeField, RegExp> = { attendance: /出缺席|出席|出勤|attendance/, homework: /作業|homework/, personal: /個人|personal/ };

export interface GradeRow {
  /** 貼上內容的第幾行 */
  line: number;
  name: string;
  /** 只有貼到的欄位；空格不算 */
  values: Partial<Record<GradeField, number>>;
}
export interface ParsedGrades {
  rows: GradeRow[];
  errors: string[];
}

/** 解析從試算表貼上的成績：Tab 或逗號隔開；有標題列就照標題對欄位，沒有就照固定順序 */
export function parseGrades(course: CourseId, text: string): ParsedGrades {
  const fields = GRADE_FIELDS[course];
  const rows: GradeRow[] = [];
  const errors: string[] = [];
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|\r|\n/);
  const firstAt = lines.findIndex((l) => l.trim() !== '');
  if (firstAt < 0) return { rows, errors: ['還沒有貼上內容'] };
  const first = lines[firstAt];
  const delimiter = first.includes('\t') ? '\t' : first.includes(',') ? ',' : '，';
  const split = (l: string) => l.split(delimiter).map((s) => s.trim().replace(/^"([\s\S]*)"$/, '$1').replace(/""/g, '"').trim());

  let nameAt = 0;
  let cols: { key: GradeField; label: string; at: number }[] = fields.map((f, i) => ({ ...f, at: i + 1 }));
  const head = split(first).map((h) => h.normalize('NFKC').toLowerCase());
  const headName = head.findIndex((h) => h.includes('姓名') || h === '學生' || h === 'name');
  const hasHead = headName >= 0;
  if (hasHead) {
    nameAt = headName;
    cols = fields.map((f) => ({ ...f, at: head.findIndex((h) => FIELD_WORDS[f.key].test(h)) })).filter((c) => c.at >= 0);
    if (cols.length === 0) {
      return { rows, errors: [`標題列找不到「${fields.map((f) => f.label).join('」或「')}」，是不是選錯課堂了？`] };
    }
  }

  const seen = new Map<string, number>();
  lines.forEach((raw, i) => {
    if (i < firstAt || (hasHead && i === firstAt) || raw.trim() === '') return;
    const line = i + 1;
    const cells = split(raw);
    if (cells.every((c) => c === '')) return;
    const name = normalizeName(cells[nameAt] ?? '');
    if (!name) return void errors.push(`第 ${line} 行：沒有姓名`);
    if (cells.length < 2) return void errors.push(`第 ${line} 行：「${name.slice(0, 20)}」後面沒有分數，中間要用 Tab 或逗號隔開`);
    const prev = seen.get(nameKey(name));
    if (prev !== undefined) return void errors.push(`第 ${line} 行：「${name}」重複了（第 ${prev} 行已經有）`);
    seen.set(nameKey(name), line);
    const values: GradeRow['values'] = {};
    for (const c of cols) {
      const cell = (cells[c.at] ?? '').normalize('NFKC').trim();
      if (cell === '' || /^[-—–]+$/.test(cell) || cell === TODO_TEXT || cell === NOT_SCORED) continue;
      const v = /^\d{1,3}(\.\d+)?$/.test(cell) ? Number(cell) : NaN;
      if (!(v <= 100)) {
        errors.push(`第 ${line} 行：「${name}」的${c.label}「${cell.slice(0, 20)}」要是 0 到 100 的數字`);
        continue;
      }
      values[c.key] = v;
    }
    rows.push({ line, name, values });
  });
  if (rows.length === 0 && errors.length === 0) errors.push('沒有讀到任何成績');
  return { rows, errors };
}

export interface GradeEntry extends ExtraGrade {
  name: string;
}
/** 貼上的成績和現有的合併：沒貼到的欄位保留原本的分數 */
export function mergeGrades(rows: readonly GradeRow[], existing: Record<string, ExtraGrade>): GradeEntry[] {
  const now = new Map(Object.entries(existing).map(([name, g]) => [nameKey(name), g]));
  return rows.map((r) => {
    const old = now.get(nameKey(r.name));
    return {
      name: r.name,
      attendance: r.values.attendance ?? old?.attendance ?? null,
      homework: r.values.homework ?? old?.homework ?? null,
      personal: r.values.personal ?? old?.personal ?? null,
    };
  });
}

// ---------- 台灣時間的輸入框 ----------

/** 毫秒 → datetime-local 的值「2027-01-14T13:05」，一律台灣時間 */
export function toTaipeiInput(t: number | null): string {
  return t === null ? '' : new Date(t + 8 * 3600_000).toISOString().slice(0, 16);
}
/** datetime-local 的值（台灣時間）→ 毫秒；空白是 null，格式不對是 undefined */
export function fromTaipeiInput(text: string): number | null | undefined {
  const s = text.normalize('NFKC').trim();
  if (s === '') return null;
  // 舊瀏覽器沒有日期選擇器，會變成一般文字框：也接受「2027/1/14 13:05」
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:T|\s+)(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(s);
  if (!m) return undefined;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const t = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(t);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59) return undefined;
  return t - 8 * 3600_000;
}
