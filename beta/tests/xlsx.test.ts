// .xlsx 產生器：檢查 zip 結構、XML 內容；電腦有 python openpyxl 時，再用它真的打開一次。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 as nodeCrc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildXlsx, columnName, crc32, excelTaipeiDate, sheetNames, xmlEscape, type XlsxSheet } from '../shared/xlsx.ts';

/** 讀不壓縮的 zip：從結尾的目錄開始，順便檢查 CRC */
function unzip(bytes: Uint8Array): Record<string, string> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  expect(p + v.getUint32(end + 12, true)).toBe(end);
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const crc = v.getUint32(p + 16, true);
    const size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const local = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    expect(v.getUint32(local, true)).toBe(0x04034b50);
    const start = local + 30 + v.getUint16(local + 26, true);
    const data = bytes.subarray(start, start + size);
    expect(nodeCrc32(data)).toBe(crc);
    out[name] = new TextDecoder().decode(data);
    p += 46 + nameLen;
  }
  return out;
}

const SAMPLE: XlsxSheet[] = [
  {
    name: '成績',
    columns: [
      { header: '姓名', width: 14 },
      { header: '分數 A', width: 10, fmt: '0.0' },
      { header: '分數 B', width: 10, fmt: '0.00' },
      { header: '總分', width: 10, fmt: '0.0' },
      { header: '說明', width: 40, wrap: true },
    ],
    rows: [
      ['王小明', 85, 90.123, { f: 'IF(COUNT(B2:C2)=2,B2*0.5+C2*0.5,"待補")', v: 87.5615, bold: true }, '第一行\r\n第二行 <b>&"引號"'],
      ['=1+1', null, 70, { f: 'IF(COUNT(B3:C3)=2,B3*0.5+C3*0.5,"待補")', v: '待補' }, '+886 和 -5 和 @SUM(A1)\u0007\u0000'],
      ['  前後空白 ', 0, NaN, undefined, '_x0041_ 不是 A，落單 \ud83d 和完整 \ud83d\ude00'],
    ],
  },
  { name: 'A/B:C*[1]?', columns: [{ header: '時間', width: 20, fmt: 'datetime' }, { header: '人數', width: 8, fmt: '0' }], rows: [[excelTaipeiDate(Date.UTC(2027, 0, 14, 5, 5)), 3]] },
];

describe('xlsx 產生器', () => {
  it('CRC32 和標準一致', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it('欄名：A…Z、AA…', () => {
    expect([0, 25, 26, 51, 52, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA']);
  });

  it('工作表名稱：去掉不合法字元、最多 31 字、不重複', () => {
    const long = '很長的名字'.repeat(10);
    const names = sheetNames(['A/B:C*[1]?', "'引號'", '', long, long, 'abc', 'ABC']);
    expect(names[0]).toBe('A B C 1');
    expect(names[1]).toBe('引號');
    expect(names[2]).toBe('工作表3');
    expect(names[3]).toHaveLength(31);
    expect(names[4]).toHaveLength(31);
    expect(names[4]).toMatch(/ \(2\)$/);
    expect(names[6]).toBe('ABC (2)');
  });

  it('XML 跳脫，去掉不合法的控制字元，保留換行和 Tab', () => {
    expect(xmlEscape('<a href="x">&\u0000\u0008\u001f\ufffe</a>\n\t')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;\n\t');
  });

  it('zip 可以解開，內容正確', () => {
    const files = unzip(buildXlsx(SAMPLE));
    expect(Object.keys(files)).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);
    const s1 = files['xl/worksheets/sheet1.xml'];
    expect(s1).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    expect(s1).toContain('<col min="1" max="1" width="14" customWidth="1"/>');
    // 使用者的「=1+1」是文字，不是公式
    expect(s1).toContain('t="inlineStr"><is><t xml:space="preserve">=1+1</t></is></c>');
    expect(s1.match(/<f>/g)).toHaveLength(2);
    expect(s1).toContain('<f>IF(COUNT(B2:C2)=2,B2*0.5+C2*0.5,&quot;待補&quot;)</f><v>87.5615</v>');
    expect(s1).toMatch(/<c r="D3" s="\d+" t="str"><f>[^<]+<\/f><v>待補<\/v><\/c>/);
    expect(s1).toContain('_x005F_x0041_ 不是 A，落單  和完整 \ud83d\ude00');
    // 空白、NaN 都沒有值，不會變成 0；真的 0 分會留著
    expect(s1).toMatch(/<c r="B3" s="\d+"\/>/);
    expect(s1).toMatch(/<c r="C4" s="\d+"\/>/);
    expect(s1).toMatch(/<c r="B4" s="\d+"><v>0<\/v><\/c>/);
    for (const [name, xml] of Object.entries(files)) {
      // eslint-disable-next-line no-control-regex
      expect(xml, name).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
    }
  });

  const hasOpenpyxl = (() => {
    try {
      execFileSync('python3', ['-I', '-c', 'import openpyxl'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();
  it.skipIf(!hasOpenpyxl)('python openpyxl 打得開，值、公式、格式都對', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xlsx-'));
    try {
      const file = join(dir, 'a.xlsx');
      writeFileSync(file, buildXlsx(SAMPLE));
      const script = `
import json, sys, openpyxl
f = openpyxl.load_workbook(sys.argv[1]); v = openpyxl.load_workbook(sys.argv[1], data_only=True)
a, b = f.worksheets; av, bv = v.worksheets
print(json.dumps({
  "names": f.sheetnames, "freeze": [a.freeze_panes, b.freeze_panes], "bold": a["A1"].font.b, "width": a.column_dimensions["E"].width,
  "formula": a["D2"].value, "cached": [av["D2"].value, av["D3"].value], "fmt": [a["B2"].number_format, a["C2"].number_format, b["B2"].number_format],
  "text": [a["A3"].value, a["A3"].data_type, a["A4"].value, a["E2"].value, a["E3"].value], "wrap": a["E2"].alignment.wrap_text,
  "blank": [a["B3"].value, a["C4"].value, a["B4"].value], "time": str(b["A2"].value)}))`;
      const out = JSON.parse(execFileSync('python3', ['-I', '-c', script, file], { encoding: 'utf8' }));
      expect(out).toEqual({
        names: ['成績', 'A B C 1'],
        freeze: ['A2', 'A2'],
        bold: true,
        width: 40,
        formula: '=IF(COUNT(B2:C2)=2,B2*0.5+C2*0.5,"待補")',
        cached: [87.5615, '待補'],
        fmt: ['0.0', '0.00', '0'],
        text: ['=1+1', 's', '  前後空白 ', '第一行\n第二行 <b>&"引號"', '+886 和 -5 和 @SUM(A1)'],
        wrap: true,
        blank: [null, null, 0],
        time: '2027-01-14 13:05:00',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
