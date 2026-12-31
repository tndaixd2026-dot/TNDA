// 最小的 .xlsx 產生器（不用套件）：多個工作表、欄寬、凍結標題列、數字格式、公式（含算好的值）、自動換行。
// .xlsx 就是一包 XML 的 zip；這裡用「不壓縮」的 zip，Excel、Numbers、Google 試算表都能開。

export type XlsxFormat = '0' | '0.0' | '0.00' | 'datetime';

export interface XlsxCellSpec {
  /** 文字、數字；null 是空白格。有公式時是算好的結果（還沒重算的軟體會先顯示它） */
  v?: string | number | null;
  /** 公式，不用寫開頭的 = */
  f?: string;
  fmt?: XlsxFormat;
  wrap?: boolean;
  bold?: boolean;
}
export type XlsxCell = string | number | null | undefined | XlsxCellSpec;

export interface XlsxColumn {
  header: string;
  /** 欄寬（大約是幾個英文字） */
  width: number;
  /** 這一欄每一格的預設格式 */
  fmt?: XlsxFormat;
  wrap?: boolean;
}
export interface XlsxSheet {
  name: string;
  columns: XlsxColumn[];
  /** 不含標題列；第一筆資料在 Excel 的第 2 列 */
  rows: XlsxCell[][];
}

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

// ---------- 文字 ----------

/** Excel 一格最多 32767 個字 */
const MAX_CELL_TEXT = 32_767;

/** 去掉 XML 1.0 不允許的字元：控制字元（保留 Tab、換行）、落單的代理字元、U+FFFE／U+FFFF */
function cleanXmlText(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff]/g, (m) => (m.length === 2 ? m : ''));
}
export function xmlEscape(s: string): string {
  return cleanXmlText(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
/** 儲存格的文字：另外擋掉 Excel 會自己解碼的「_x0041_」寫法 */
function cellText(s: string): string {
  let text = cleanXmlText(s);
  if (text.length > MAX_CELL_TEXT) text = text.slice(0, MAX_CELL_TEXT);
  return xmlEscape(text.replace(/_(?=x[0-9a-fA-F]{4}_)/g, '_x005F_'));
}

/** 0 → A、25 → Z、26 → AA */
export function columnName(index: number): string {
  let s = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** 工作表名稱：去掉 Excel 不接受的字元、最多 31 字、不能重複 */
export function sheetNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((raw, i) => {
    const base = trimQuotes(cleanXmlText(raw).replace(/[[\]:*?/\\\n\t]/g, ' ').replace(/\s+/g, ' ')).slice(0, 31).trim() || `工作表${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      const tail = ` (${n})`;
      name = base.slice(0, 31 - tail.length) + tail;
    }
    used.add(name.toLowerCase());
    return name;
  });
}
function trimQuotes(s: string): string {
  return s.replace(/^[\s']+|[\s']+$/g, '');
}

/** 時間 → Excel 的日期數字（一律換成台灣時間，不受電腦時區影響） */
export function excelTaipeiDate(t: number): number {
  return (t + 8 * 3600_000) / 86_400_000 + 25_569;
}

// ---------- 樣式 ----------

const NUM_FMT_ID: Record<XlsxFormat, number> = { '0': 1, '0.00': 2, '0.0': 164, datetime: 165 };

/** 用到的樣式才寫進檔案；第 0 個是預設樣式 */
class Styles {
  private keys = ['|||'];
  private xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];

  id(o: { fmt?: XlsxFormat; wrap?: boolean; bold?: boolean; header?: boolean }): number {
    const key = `${o.fmt ?? ''}|${o.wrap ? 1 : ''}|${o.bold ? 1 : ''}|${o.header ? 1 : ''}`;
    // 數字欄（包含標題和「待補」「未評」）都靠右，看起來才會對齊
    const right = o.fmt ? ' horizontal="right"' : '';
    const at = this.keys.indexOf(key);
    if (at >= 0) return at;
    const numFmt = o.fmt && !o.header ? NUM_FMT_ID[o.fmt] : 0;
    const font = o.bold || o.header ? 1 : 0;
    const align = o.header
      ? `<alignment${right} vertical="center" wrapText="1"/>`
      : `<alignment${right} vertical="top"${o.wrap ? ' wrapText="1"' : ''}/>`;
    this.keys.push(key);
    this.xfs.push(
      `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${o.header ? 2 : 0}" borderId="${o.header ? 1 : 0}" xfId="0"` +
        `${numFmt ? ' applyNumberFormat="1"' : ''}${font ? ' applyFont="1"' : ''}${o.header ? ' applyFill="1" applyBorder="1"' : ''} applyAlignment="1">${align}</xf>`,
    );
    return this.keys.length - 1;
  }

  xml(): string {
    return (
      XML_HEAD +
      `<styleSheet xmlns="${NS_MAIN}">` +
      '<numFmts count="2"><numFmt numFmtId="164" formatCode="0.0"/><numFmt numFmtId="165" formatCode="yyyy/m/d\\ hh:mm"/></numFmts>' +
      '<fonts count="2"><font><sz val="12"/><name val="Microsoft JhengHei"/><family val="2"/></font><font><b/><sz val="12"/><name val="Microsoft JhengHei"/><family val="2"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFFFD9CE"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
      '<border><left/><right/><top/><bottom style="medium"><color rgb="FF000000"/></bottom><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>'
    );
  }
}

// ---------- 工作表 ----------

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function cellXml(ref: string, cell: XlsxCell, col: XlsxColumn, styles: Styles): string {
  const c: XlsxCellSpec = cell !== null && typeof cell === 'object' ? cell : { v: cell };
  const v = c.v ?? null;
  // 數字格式只放在數字格；「待補」這類文字照一般文字顯示
  const style = styles.id({ fmt: c.fmt ?? col.fmt, wrap: c.wrap ?? col.wrap, bold: c.bold });
  const s = style ? ` s="${style}"` : '';
  if (c.f !== undefined) {
    const f = `<f>${xmlEscape(c.f)}</f>`;
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${s}>${f}<v>${v}</v></c>`;
    if (typeof v === 'string') return `<c r="${ref}"${s} t="str">${f}<v>${cellText(v)}</v></c>`;
    return `<c r="${ref}"${s}>${f}</c>`;
  }
  if (typeof v === 'number') return Number.isFinite(v) ? `<c r="${ref}"${s}><v>${v}</v></c>` : `<c r="${ref}"${s}/>`;
  if (v === null || v === '') return style ? `<c r="${ref}"${s}/>` : '';
  // inlineStr：不管開頭是不是 = + - @，都只會當成文字，不會變成公式
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${cellText(v)}</t></is></c>`;
}

function sheetXml(sheet: XlsxSheet, first: boolean, styles: Styles): string {
  const lastCol = columnName(Math.max(sheet.columns.length - 1, 0));
  const rows = [
    `<row r="1" ht="24" customHeight="1">${sheet.columns
      .map((c, i) => `<c r="${columnName(i)}1" s="${styles.id({ header: true, fmt: c.fmt })}" t="inlineStr"><is><t xml:space="preserve">${cellText(c.header)}</t></is></c>`)
      .join('')}</row>`,
    ...sheet.rows.map((row, r) => {
      const n = r + 2;
      return `<row r="${n}">${sheet.columns.map((c, i) => cellXml(`${columnName(i)}${n}`, row[i], c, styles)).join('')}</row>`;
    }),
  ];
  return (
    XML_HEAD +
    `<worksheet xmlns="${NS_MAIN}">` +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    `<dimension ref="A1:${lastCol}${sheet.rows.length + 1}"/>` +
    `<sheetViews><sheetView${first ? ' tabSelected="1"' : ''} workbookViewId="0">` +
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' +
    '</sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="18"/>' +
    `<cols>${sheet.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    // 列印：A4 橫式，所有欄位縮在同一頁寬
    '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>' +
    '</worksheet>'
  );
}

/** 做出整個 .xlsx 檔案的內容 */
export function buildXlsx(sheets: readonly XlsxSheet[]): Uint8Array {
  const names = sheetNames(sheets.map((s) => s.name));
  const styles = new Styles();
  const pages = sheets.map((s, i) => sheetXml(s, i === 0, styles));
  const files: [string, string][] = [
    [
      '[Content_Types].xml',
      XML_HEAD +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        pages
          .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
          .join('') +
        '</Types>',
    ],
    ['_rels/.rels', `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    [
      'xl/workbook.xml',
      XML_HEAD +
        `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><bookViews><workbookView activeTab="0"/></bookViews>` +
        `<sheets>${names.map((n, i) => `<sheet name="${xmlEscape(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>` +
        // 打開時重算一次公式
        '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>',
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}">` +
        pages.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
        `<Relationship Id="rId${pages.length + 1}" Type="${NS_REL}/styles" Target="styles.xml"/></Relationships>`,
    ],
    ['xl/styles.xml', styles.xml()],
    ...pages.map((xml, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, xml]),
  ];
  const enc = new TextEncoder();
  return zipStore(files.map(([name, text]) => ({ name, data: enc.encode(text) })));
}

// ---------- zip（不壓縮） ----------

let crcTable: Uint32Array | null = null;
export function crc32(data: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const entries = files.map((f) => ({ name: enc.encode(f.name), data: f.data, crc: crc32(f.data) }));
  const size = entries.reduce((n, e) => n + 30 + 46 + e.name.length * 2 + e.data.length, 22);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let pos = 0;
  const u16 = (v: number) => {
    view.setUint16(pos, v, true);
    pos += 2;
  };
  const u32 = (v: number) => {
    view.setUint32(pos, v, true);
    pos += 4;
  };
  const bytes = (b: Uint8Array) => {
    out.set(b, pos);
    pos += b.length;
  };
  /** 版本、旗標（檔名是 UTF-8）、不壓縮、時間（固定 1980/1/1）、CRC、大小、檔名長度：兩種標頭共用 */
  const common = (e: (typeof entries)[number]) => {
    u16(20);
    u16(0x0800);
    u16(0);
    u16(0);
    u16(0x0021);
    u32(e.crc);
    u32(e.data.length);
    u32(e.data.length);
    u16(e.name.length);
    u16(0);
  };
  const offsets: number[] = [];
  for (const e of entries) {
    offsets.push(pos);
    u32(0x04034b50);
    common(e);
    bytes(e.name);
    bytes(e.data);
  }
  const dirStart = pos;
  entries.forEach((e, i) => {
    u32(0x02014b50);
    u16(20);
    common(e);
    u16(0);
    u16(0);
    u16(0);
    u32(0);
    u32(offsets[i]);
    bytes(e.name);
  });
  const dirSize = pos - dirStart;
  u32(0x06054b50);
  u16(0);
  u16(0);
  u16(entries.length);
  u16(entries.length);
  u32(dirSize);
  u32(dirStart);
  u16(0);
  return out;
}
