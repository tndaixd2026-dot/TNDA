// 期末成績 Excel：用資料庫（PGlite）真的算一次，再和手算的數字對照。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../server/db.ts';
import {
  angelRanks,
  exportFileName,
  exportGaps,
  exportSheets,
  fromTaipeiInput,
  mergeGrades,
  parseGrades,
  round2,
  toTaipeiInput,
} from '../shared/export.ts';
import type { ExportData } from '../shared/score.ts';
import type { AdminOverview, RosterEntry } from '../shared/types.ts';
import { buildXlsx, excelTaipeiDate, type XlsxCell, type XlsxCellSpec, type XlsxSheet } from '../shared/xlsx.ts';

const PW = 'admin';
const val = (c: XlsxCell): string | number | null => (c !== null && typeof c === 'object' ? (c.v ?? null) : (c ?? null));
const formula = (c: XlsxCell) => (c as XlsxCellSpec).f;
/** 每一列變成「標題 → 值」 */
const table = (s: XlsxSheet) => s.rows.map((r) => Object.fromEntries(s.columns.map((c, i) => [c.header, val(r[i])])));

const W1 = '第1組：牆';
const W2 = '第2組：光';
const W3 = '第3組';
const W4 = '第10組';
const T1 = '第1組：風';
const ROSTER: RosterEntry[] = [
  { course: 'wed', name: '甲', group: W1 },
  { course: 'wed', name: '乙', group: W1 },
  { course: 'wed', name: '丁', group: W2 },
  { course: 'wed', name: '戊', group: W3 },
  { course: 'wed', name: '辛', group: W4 },
  { course: 'thu', name: '甲', group: T1 },
  { course: 'thu', name: '己', group: T1 },
  { course: 'thu', name: '庚', group: T1 },
  { course: 'thu', name: '壬', group: '第2組' },
];

let db: Db;
let data: ExportData;
let roster: RosterEntry[];
let sheets: XlsxSheet[];
const rpc = <T,>(fn: string, args: Record<string, unknown>) => db.rpc(fn, { pw: PW, ...args }) as Promise<T>;
const at = Date.UTC(2027, 0, 14, 6, 30); // 台灣 14:30

async function score(course: string, grp: string, judge: string, v: (number | null)[]) {
  await db.pg.query(
    'insert into lab.score (course, grp, name_key, creative, visual, experience, updated_at) values ($1, $2, $3, $4, $5, $6, to_timestamp($7))',
    [course, grp, judge, ...v, at / 1000],
  );
}

beforeAll(async () => {
  db = await openDb({ dataDir: null, adminPassword: PW });
  expect(await rpc('lab_admin_roster', { entries: ROSTER, apply: true })).toMatchObject({ applied: true });
  // A、B 屬於週三，D 屬於週四；C 不屬於週三但有參加週三評審；D 不評週三
  await rpc('lab_admin_judge_save', { name: 'A', courses: { wed: { home: true, judging: true }, thu: { home: false, judging: true } } });
  await rpc('lab_admin_judge_save', { name: 'B', courses: { wed: { home: true, judging: true }, thu: { home: false, judging: false } } });
  await rpc('lab_admin_judge_save', { name: 'C', courses: { wed: { home: false, judging: true }, thu: { home: false, judging: false } } });
  await rpc('lab_admin_judge_save', { name: 'D', courses: { wed: { home: false, judging: false }, thu: { home: true, judging: true } } });
  // 週三第 1 組：79、89、61.1 → 全部平均 76.3667、週三業師平均 84
  await score('wed', W1, 'a', [90, 80, 70]);
  await score('wed', W1, 'b', [100, 90, 80]);
  await score('wed', W1, 'c', [60, 61, 62]);
  // 第 2 組：80、90、59.1 → 總和一樣是 229.1，和第 1 組同分；週三業師平均 85
  await score('wed', W2, 'a', [80, 80, 80]);
  await score('wed', W2, 'b', [90, 90, 90]);
  await score('wed', W2, 'c', [61, 60, 57]);
  // 第 3 組：A 只評了兩項，不算
  await score('wed', W3, 'a', [90, 90, null]);
  // 第 10 組：三位都是 70
  for (const j of ['a', 'b', 'c']) await score('wed', W4, j, [70, 70, 70]);
  // 週四第 1 組：D（週四）92、A（週三）50 → 全部平均 71、週四業師平均 92
  await score('thu', T1, 'd', [90, 90, 95]);
  await score('thu', T1, 'a', [50, 50, 50]);
  // 互評：甲收到 (5,4,4)、(4,4,3) → 4.5、4、3.5，平均 4 → 90 分；己收到 (3,3,3) → 80，調整成 75.5；庚沒人評
  const item = (r: string, t: string, v: number[], note: string) =>
    db.pg.query("insert into lab.peer_item values ('thu', $1, $2, $3, $4, $5, $6)", [r, t, ...v, note]);
  await item('己', '甲', [5, 4, 4], '=很會整理想法');
  await item('己', '己', [5, 5, 5], '');
  await item('庚', '甲', [4, 4, 3], '可靠');
  await item('甲', '己', [3, 3, 3], '常常晚到');
  await item('甲', '甲', [1, 1, 1], '');
  for (const k of ['甲', '己', '庚']) {
    await db.pg.query("insert into lab.peer_form (course, name_key, submitted_at, q_role, q_thanks) values ('thu', $1, to_timestamp($2), $3, '謝謝大家')", [k, at / 1000, `${k}做程式`]);
  }
  await rpc('lab_admin_peer_adjust', { course: 'thu', name: '己', score: 75.5, reason: '請假太多' });
  const apply = (course: string, entries: unknown[]) => rpc<{ applied: boolean; errors: string[] }>('lab_admin_grades_save', { course, entries, apply: true });
  expect(await apply('wed', [
    { name: '甲', attendance: 80, homework: 91, personal: null },
    { name: '乙', attendance: 100, homework: null, personal: null },
    { name: '戊', attendance: 90, homework: 90, personal: null },
  ])).toMatchObject({ applied: true });
  expect(await apply('thu', [
    { name: '甲', attendance: null, homework: null, personal: 88.5 },
    { name: '己', attendance: null, homework: null, personal: 70 },
    { name: '庚', attendance: null, homework: null, personal: 95 },
  ])).toMatchObject({ applied: true });
  data = await rpc<ExportData>('lab_admin_export', {});
  roster = (await rpc<AdminOverview>('lab_admin_overview', {})).roster;
  sheets = exportSheets(data, roster);
});
afterAll(() => db.close());

describe('六張工作表', () => {
  it('名稱和順序', () => {
    expect(sheets.map((s) => s.name)).toEqual(['VSAI 學期成績', '跨域 學期成績', '業師原始分數', '天使投資獎', '互評原始資料', '互評成績']);
    expect(() => buildXlsx(sheets)).not.toThrow();
  });

  it('VSAI：期末專題只算週三業師；缺一項就是「待補」，不會當 0 分', () => {
    const rows = table(sheets[0]);
    expect(rows.map((r) => r['組別'])).toEqual([W1, W1, W2, W3, W4]); // 第10組排在第3組後面
    const by = Object.fromEntries(rows.map((r) => [r['姓名'], r]));
    // 80×25%＋91×25%＋84×50%＝20＋22.75＋42＝84.75
    expect(by['甲']).toMatchObject({ '出缺席 25%': 80, '作業 25%': 91, '期末專題 50%': 84 });
    expect(by['甲']['總分']).toBeCloseTo(84.75, 9);
    expect(by['乙']).toMatchObject({ '出缺席 25%': 100, '作業 25%': null, '期末專題 50%': 84, 總分: '待補' });
    expect(by['丁']).toMatchObject({ '出缺席 25%': null, '作業 25%': null, '期末專題 50%': 85, 總分: '待補' });
    expect(by['戊']).toMatchObject({ '期末專題 50%': null, 總分: '待補' });
    expect(formula(sheets[0].rows[0][5])).toBe('IF(COUNT(C2:E2)=3,C2*0.25+D2*0.25+E2*0.5,"待補")');
  });

  it('跨域：團隊只算週四業師；互評用調整後的分數', () => {
    const by = Object.fromEntries(table(sheets[1]).map((r) => [r['姓名'], r]));
    // 88.5×30%＋92×40%＋90×30%＝26.55＋36.8＋27＝90.35
    expect(by['甲']).toMatchObject({ '個人 30%': 88.5, '團隊 40%': 92, '自評互評 30%': 90 });
    expect(by['甲']['總分']).toBeCloseTo(90.35, 9);
    // 70×30%＋92×40%＋75.5×30%＝21＋36.8＋22.65＝80.45
    expect(by['己']).toMatchObject({ '自評互評 30%': 75.5 });
    expect(by['己']['總分']).toBeCloseTo(80.45, 9);
    expect(by['庚']).toMatchObject({ '自評互評 30%': null, 總分: '待補' });
    expect(formula(sheets[1].rows[1][5])).toBe('IF(COUNT(C3:E3)=3,C3*0.3+D3*0.4+E3*0.3,"待補")');
  });

  it('業師原始分數：沒評的也列出來', () => {
    const rows = table(sheets[2]);
    expect(rows).toHaveLength(4 * 4 + 2 * 4); // 週三 4 組、週四 2 組，每組 4 位業師
    const find = (c: string, g: string, j: string) => rows.find((r) => String(r['課堂']).startsWith(c) && r['組別'] === g && r['業師'] === j)!;
    expect(find('VSAI', W1, 'C')).toEqual({
      課堂: 'VSAI（週三）', 組別: W1, 業師: 'C', 屬於這堂課: '否', 參與評審: '是',
      '創意 30%': 60, '視覺 30%': 61, '體驗設計 40%': 62, 加權總分: 61.1, '最後修改時間（台灣時間）': excelTaipeiDate(at),
    });
    expect(find('VSAI', W3, 'A')).toMatchObject({ 屬於這堂課: '是', '創意 30%': 90, '體驗設計 40%': '未評', 加權總分: '未評' });
    expect(find('VSAI', W1, 'D')).toMatchObject({ 參與評審: '否', '創意 30%': '未評', 加權總分: '未評', '最後修改時間（台灣時間）': null });
    expect(formula(sheets[2].rows[0][8])).toBe('IF(COUNT(F2:H2)=3,F2*0.3+G2*0.3+H2*0.4,"未評")');
  });

  it('天使投資獎：全部評審的平均、同分同名次、還沒確認就空白', () => {
    const rows = table(sheets[3]).filter((r) => r['課堂'] === 'VSAI（週三）');
    expect(rows.map((r) => [r['組別'], r['名次'], r['幾位業師'], r['確認得獎']])).toEqual([
      [W1, 1, 3, null],
      [W2, 1, 3, null],
      [W4, 3, 3, null],
      [W3, null, '未評', null],
    ]);
    // 沒有先四捨五入
    expect(rows[0]['平均']).toBeCloseTo(229.1 / 3, 9);
    expect(rows[3]['平均']).toBe('未評');
    const thu = table(sheets[3]).find((r) => r['課堂'] === '跨域（週四）')!;
    expect(thu['平均']).toBe(71);
  });

  it('確認得獎後寫「是」', async () => {
    const d = structuredClone(data);
    d.scoring.courses.wed.angel = [W2];
    const rows = table(exportSheets(d, roster)[3]);
    expect(rows.filter((r) => r['確認得獎'] === '是').map((r) => r['組別'])).toEqual([W2]);
  });

  it('互評原始資料：誰評誰、問答只放第一列、「=」開頭是文字', () => {
    const rows = table(sheets[4]);
    const mine = rows.filter((r) => r['填寫人'] === '己');
    expect(mine).toHaveLength(2);
    expect(mine[0]).toMatchObject({ 對象: '己', 是否自評: '是', 參與度: 5, 印象: '', 主要負責什麼: '己做程式', 最想感謝或改善: '謝謝大家', '送出時間（台灣時間）': excelTaipeiDate(at) });
    expect(mine[1]).toMatchObject({ 對象: '甲', 是否自評: '否', 參與度: 5, 討論積極性: 4, 說到做到: 4, 印象: '=很會整理想法', 主要負責什麼: null });
    const xml = new TextDecoder().decode(buildXlsx(sheets));
    expect(xml).toContain('<t xml:space="preserve">=很會整理想法</t>');
    expect(xml).not.toContain('<f>很會');
  });

  it('互評成績：平均、系統分數、調整後、採用；VSAI 不計入', () => {
    const rows = table(sheets[5]);
    const thu = Object.fromEntries(rows.filter((r) => r['課堂'] === '跨域（週四）').map((r) => [r['姓名'], r]));
    expect(thu['甲']).toMatchObject({ 幾人評: 2, 參與度: 4.5, 討論積極性: 4, 說到做到: 3.5, 系統分數: 90, 調整後: null, 採用分數: 90, 計入學期成績: '是' });
    expect(thu['己']).toMatchObject({ 幾人評: 1, 系統分數: 80, 調整後: 75.5, 調整原因: '請假太多', 採用分數: 75.5 });
    expect(thu['庚']).toMatchObject({ 幾人評: '未評', 參與度: null, 系統分數: null, 採用分數: '待補' });
    const wed = rows.filter((r) => r['課堂'] === 'VSAI（週三）');
    expect(wed).toHaveLength(5);
    expect(wed.every((r) => r['計入學期成績'] === '否' && r['採用分數'] === '待補')).toBe(true);
  });

  it('沒有資料的地方不會出現 0', () => {
    for (const s of sheets) for (const row of s.rows) for (const c of row) expect(val(c)).not.toBe(0);
  });

  it('還缺什麼', () => {
    const wed = exportGaps(data, roster, 'wed');
    expect(wed.map((g) => g.text)).toEqual(['2 位沒有出缺席分數', '3 位沒有作業分數', '3 位業師沒評完', '1 組還沒有期末專題分數', '天使投資獎還沒確認']);
    expect(wed[1].who).toEqual(['乙', '丁', '辛']);
    expect(wed[2].who).toEqual(['A（差 1 組）', 'B（差 1 組）', 'C（差 1 組）']);
    expect(exportGaps(data, roster, 'thu').map((g) => g.text)).toEqual(['1 位沒有個人分數', '2 位沒有互評成績', '2 位業師沒評完', '1 組還沒有團隊分數', '天使投資獎還沒確認']);
  });
});

describe('小工具', () => {
  it('同分看小數第 2 位，名次往後跳', () => {
    expect([1.005, 86.025, 86.0249, 91.235, 80].map(round2)).toEqual([1.01, 86.03, 86.02, 91.24, 80]);
    expect(angelRanks([90, 93.333333, null, 93.33, 90.004, 70])).toEqual([3, 1, null, 1, 3, 5]);
    expect(angelRanks([])).toEqual([]);
  });
  it('檔名用台灣時間', () => {
    expect(exportFileName(Date.UTC(2027, 0, 14, 16, 5))).toBe('期末提報成績_20270115-0005.xlsx');
  });
  it('datetime-local 一律當台灣時間', () => {
    const t = Date.UTC(2027, 0, 14, 5, 5);
    expect(toTaipeiInput(t)).toBe('2027-01-14T13:05');
    expect(fromTaipeiInput('2027-01-14T13:05')).toBe(t);
    expect(fromTaipeiInput('2027-01-14T13:05:00')).toBe(t);
    expect(fromTaipeiInput('2027/1/14 13:05')).toBe(t);
    expect(fromTaipeiInput('2027-01-01T00:30')).toBe(Date.UTC(2026, 11, 31, 16, 30));
    expect(toTaipeiInput(null)).toBe('');
    expect(fromTaipeiInput(' ')).toBeNull();
    expect(fromTaipeiInput('2027-02-30T10:00')).toBeUndefined();
    expect(fromTaipeiInput('2027-01-14T25:00')).toBeUndefined();
    expect(fromTaipeiInput('下午一點')).toBeUndefined();
  });
});

describe('貼上其他成績', () => {
  it('Tab、逗號、全形數字、有沒有標題列都可以；空格不算', () => {
    expect(parseGrades('wed', '王小明\t85\t90.5\r\n李小華\t\t８８\n\n張大同\t-\t待補\n')).toEqual({
      rows: [
        { line: 1, name: '王小明', values: { attendance: 85, homework: 90.5 } },
        { line: 2, name: '李小華', values: { homework: 88 } },
        { line: 4, name: '張大同', values: {} },
      ],
      errors: [],
    });
    expect(parseGrades('thu', '姓名,個人\n王小明,0').rows).toEqual([{ line: 2, name: '王小明', values: { personal: 0 } }]);
    expect(parseGrades('thu', '王小明，77').rows[0].values).toEqual({ personal: 77 });
    // 標題列的順序不同、有多的欄位也對得到
    expect(parseGrades('wed', '學號\t姓名\t作業 25%\t出缺席 25%\nA1\t王小明\t70\t60').rows[0]).toEqual({ line: 2, name: '王小明', values: { attendance: 60, homework: 70 } });
    // 只貼一個欄位
    expect(parseGrades('wed', '姓名\t作業\n王小明\t70').rows[0].values).toEqual({ homework: 70 });
  });
  it('錯誤說明是哪一行', () => {
    const p = parseGrades('wed', '王小明\t101\t90\n王小明\t80\t80\n\t80\t80\n李小華 80 90\n張大同\t八十\t70');
    expect(p.errors).toEqual([
      '第 1 行：「王小明」的出缺席「101」要是 0 到 100 的數字',
      '第 2 行：「王小明」重複了（第 1 行已經有）',
      '第 3 行：沒有姓名',
      '第 4 行：「李小華 80 90」後面沒有分數，中間要用 Tab 或逗號隔開',
      '第 5 行：「張大同」的出缺席「八十」要是 0 到 100 的數字',
    ]);
    expect(parseGrades('thu', '姓名\t出缺席\t作業\n王小明\t1\t2').errors).toEqual(['標題列找不到「個人」，是不是選錯課堂了？']);
    expect(parseGrades('wed', '  \n').errors).toEqual(['還沒有貼上內容']);
    expect(parseGrades('wed', '姓名\t作業').errors).toEqual(['沒有讀到任何成績']);
  });
  it('沒貼到的欄位保留原本的分數', () => {
    const rows = parseGrades('wed', 'Amy\t\t0\n新同學\t50\t').rows;
    expect(mergeGrades(rows, { AMY: { attendance: 90, homework: 80, personal: null } })).toEqual([
      { name: 'Amy', attendance: 90, homework: 0, personal: null },
      { name: '新同學', attendance: 50, homework: null, personal: null },
    ]);
  });
});
