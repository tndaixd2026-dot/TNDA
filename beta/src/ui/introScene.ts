// 開場動畫的畫面：照主視覺畫（文字符號排成的蛋、小雞、碎片、像素標題，深色底）。
// 走勢線從左邊往上爬，碰到蛋以後沿著主視覺那條裂縫走過去，蛋就從這條線裂開。
// 只依畫面大小和時間計算，沒有任何人的資料。
import { BAND, CHICK, DEBRIS, DOTS, FACE, GLYPHS, LID, RAIN, SHELL, TITLE, WORDS } from './introData.ts';

/** 每一段的長度（毫秒）：排蛋和走勢線、裂開和標題、收場 */
export const DRAW_MS = 1900;
export const HATCH_MS = 2200;
export const OUT_MS = 640;

/** 走勢線：開始爬、碰到蛋、走完裂縫 */
const LINE_FROM = 200;
const LINE_HIT = 1180;
const LINE_THROUGH = 1600;

/** 主視覺的格子：一個字的寬和高、第一格的左上角、整張的大小 */
const CELL_W = 9.7195;
const CELL_H = 19.44;
const GRID_X = 884;
const GRID_Y = 39;
const ART_W = 2177;
const ART_H = 1088.5;
/** 底線（_）在一格裡的高度，裂縫照這個位置走 */
const BASE = 16.8;
/** 標題往四個角的範圍、裂開以後整顆蛋的範圍 */
const TITLE_BOX = { x: 221, y: 234, w: 812, h: 807 };
const EGG_BOX = { x: 884, y: 42, w: 553, h: 1004 };
/** 右邊的字（課名、日期、地點、TNDA 標誌）的右緣 */
const WORDS_RIGHT = 1970;
/** 還沒裂開時，上半片蛋殼往左 7 格、往下 16 列就會蓋回去 */
const LID_SHUT = { col: -7, row: 16 };

export const COLORS = {
  ground: '#120b13',
  shell: '#ffffff',
  chick: '#f3c300',
  orange: '#e54c27',
  rain: '#afb2ae',
  paper: '#f5efe5',
  /** 登入頁的橘底，收場時接過去 */
  login: '#ff4f2c',
};

/** 主視覺的座標換成畫面的座標：螢幕 = 座標 × s + (x, y) */
export interface Camera {
  s: number;
  x: number;
  y: number;
}

export interface IntroLayout {
  /** 直的畫面（tall）蛋在上、標題疊在左下；橫的照主視覺排，夠寬時（wide）右邊的字也放上來 */
  shape: 'tall' | 'middle' | 'wide';
  from: Camera;
  to: Camera;
  title: Camera;
  rain: Camera;
  /** 走勢線的轉折點，最後一點接到裂縫 */
  trail: [number, number][];
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const span = (t: number, from: number, to: number) => clamp((t - from) / (to - from), 0, 1);
const easeOut = (k: number) => 1 - (1 - k) ** 3;
const easeInOut = (k: number) => 0.5 - Math.cos(Math.PI * k) / 2;
/** 衝過頭一點再回來 */
const easeBack = (k: number) => 1 + 2.4 * (k - 1) ** 3 + 1.4 * (k - 1) ** 2;
/** 固定的亂數：同一格每次都一樣，重算畫面時不會跳 */
export function noise(a: number, b = 0): number {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
}

/** 讓座標 (px, py) 落在畫面的 (sx, sy) */
const aim = (s: number, px: number, py: number, sx: number, sy: number): Camera => ({ s, x: sx - px * s, y: sy - py * s });

/** 走勢的高低（0 = 起點、1 = 裂縫的高度）：整體往上，中間有漲有跌 */
const WALK = [
  0, 0.07, 0.03, 0.13, 0.21, 0.15, 0.27, 0.22, 0.31, 0.25, 0.19, 0.32, 0.41, 0.36, 0.48, 0.43, 0.37, 0.53, 0.62, 0.56, 0.67, 0.6, 0.78, 0.71, 0.9, 1,
];

export function introLayout(w: number, h: number): IntroLayout {
  const shape = w / h < 0.95 ? 'tall' : w / h < 1.5 ? 'middle' : 'wide';
  const eggX = EGG_BOX.x + EGG_BOX.w / 2;
  // 還沒裂開的蛋：中心大約在第 26 行、第 34 列
  const shutX = GRID_X + 26 * CELL_W;
  const shutY = GRID_Y + 34 * CELL_H;
  let to: Camera;
  let from: Camera;
  let title: Camera;
  let rain: Camera;
  if (shape === 'tall') {
    const s = Math.min((w - 20) / EGG_BOX.w, (h * 0.8) / EGG_BOX.h);
    to = aim(s, eggX, EGG_BOX.y, w / 2, h * 0.035);
    const small = Math.min((w * 0.52) / (52 * CELL_W), (h * 0.5) / (36 * CELL_H));
    from = aim(small, shutX, shutY, w * 0.69, h * 0.42);
    const ts = Math.min((w * 0.86) / TITLE_BOX.w, (h * 0.385) / TITLE_BOX.h);
    title = aim(ts, TITLE_BOX.x, TITLE_BOX.y + TITLE_BOX.h, Math.max(10, (w - EGG_BOX.w * s) / 2 - 8), h - 84);
    rain = aim(Math.max(s * 0.8, 0.5), 700, ART_H / 2, w / 2, h / 2);
  } else {
    const right = shape === 'wide' ? WORDS_RIGHT : EGG_BOX.x + EGG_BOX.w;
    const s = Math.min((w * 0.95) / (right - TITLE_BOX.x), (h * 0.955) / EGG_BOX.h);
    to = aim(s, (TITLE_BOX.x + right) / 2, EGG_BOX.y + EGG_BOX.h / 2, w / 2, h / 2);
    from = aim(s * 0.84, shutX, shutY, to.x + shutX * s, h * 0.5);
    title = to;
    rain = to;
  }

  // 走勢線：從畫面左邊外面開始，一路爬到裂縫的左端
  const [ex, ey] = crackPoint(0);
  const x0 = (-12 - from.x) / from.s;
  const rise = clamp(h * (shape === 'tall' ? 0.24 : 0.34), 60, 420) / from.s;
  const walk = (ex - x0) * from.s < 300 ? WALK.slice(-11).map((v, _, all) => (v - all[0]) / (1 - all[0])) : WALK;
  const trail = walk.map((v, i): [number, number] => [x0 + ((ex - x0) * i) / (walk.length - 1), ey + rise * (1 - v)]);
  return { shape, from, to, title, rain, trail };
}

interface Bit {
  ch: string;
  c: number;
  r: number;
}

const bits = (rows: string[], first: number): Bit[] =>
  rows.flatMap((row, i) => [...row].flatMap((ch, c) => (ch === ' ' ? [] : [{ ch, c, r: first + i }])));

const LID_BITS = bits(LID, 0);
const SHELL_BITS = bits(SHELL, 29);
const CHICK_BITS = bits(CHICK, 20);
const FACE_BITS = bits(FACE, 20);
const DEBRIS_BITS = bits(DEBRIS, 14);
const SHELL_AT = new Set(SHELL_BITS.map((b) => b.r * 100 + b.c));

/** 還沒裂開的蛋：上半片蓋回去，裂縫的地方先換成蛋殼的紋路 */
const SHUT_BITS: (Bit & { crack?: string })[] = (() => {
  const at = new Map<number, Bit & { crack?: string }>();
  for (const b of SHELL_BITS) at.set(b.r * 100 + b.c, { ...b });
  for (const b of LID_BITS) {
    const r = b.r + LID_SHUT.row;
    const c = b.c + LID_SHUT.col;
    at.set(r * 100 + c, { ch: b.ch, r, c });
  }
  for (const b of bits(BAND, 29)) {
    const key = b.r * 100 + b.c;
    const old = at.get(key);
    at.set(key, old && old.ch !== b.ch ? { ...b, crack: old.ch } : b);
  }
  return [...at.values()];
})();

/** 裂縫由左到右的每一步（行、高度），從 _ / \ 三種字讀出來 */
const CRACK: [number, number][] = SHUT_BITS.filter((b) => b.crack && '_/\\'.includes(b.crack))
  .map((b): [number, number] => [b.c, b.r + (b.crack === '/' ? -0.5 : b.crack === '\\' ? 0.5 : 0)])
  .sort((a, b) => a[0] - b[0]);
const crackPoint = (i: number): [number, number] => [GRID_X + (CRACK[i][0] + 0.5) * CELL_W, GRID_Y + CRACK[i][1] * CELL_H + BASE];

const GLYPH_KEYS = Object.keys(GLYPHS);
const GLYPH_AT: Record<string, number> = Object.fromEntries(GLYPH_KEYS.map((k, i) => [k, i]));
/** 蛋殼排出來之前閃一下的字 */
const SPARKS = '/\\|-+*:.';
/** 字的外形會超出格子一點 */
const PAD = 2;

function sheet(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(w));
  canvas.height = Math.max(1, Math.ceil(h));
  return { canvas, ctx: canvas.getContext('2d')! };
}

/** 先把每個字畫成小圖，動畫時只要貼上去 */
class Letters {
  private readonly slotW: number;
  private readonly slotH: number;
  private readonly sheets: Record<string, HTMLCanvasElement> = {};

  private readonly k: number;

  constructor(k: number, colors: string[]) {
    this.k = k;
    this.slotW = Math.ceil((CELL_W + PAD * 2) * k);
    this.slotH = Math.ceil((CELL_H + PAD * 2) * k);
    const paths = GLYPH_KEYS.map((ch) => new Path2D(GLYPHS[ch]));
    for (const color of colors) {
      const { canvas, ctx } = sheet(this.slotW * paths.length, this.slotH);
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineWidth = 0.8;
      paths.forEach((p, i) => {
        ctx.setTransform(k, 0, 0, k, i * this.slotW + PAD * k, PAD * k);
        ctx.fill(p);
        // 小雞的筆畫加粗一點，字很小的時候（手機）也看得出是黃色
        if (color === COLORS.chick) ctx.stroke(p);
      });
      this.sheets[color] = canvas;
    }
  }

  /** (x, y) 是格子的左上角、s 是大小，都是畫布的像素 */
  put(ctx: CanvasRenderingContext2D, color: string, ch: string, x: number, y: number, s: number) {
    const i = GLYPH_AT[ch];
    if (i === undefined) return;
    const z = s / this.k;
    ctx.drawImage(this.sheets[color], i * this.slotW, 0, this.slotW, this.slotH, x - PAD * s, y - PAD * s, this.slotW * z, this.slotH * z);
  }
}

/** 標題四塊落下來的時間（從裂開算起） */
const TITLE_AT = [280, 430, 580, 760];

export class IntroScene {
  readonly layout: IntroLayout;
  private readonly w: number;
  private readonly h: number;
  private readonly dpr: number;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly letters: Letters;
  private readonly rain: HTMLCanvasElement;
  private readonly titles: { canvas: HTMLCanvasElement; x: number; y: number }[];
  private readonly words: { x: number; y: number; w: number; h: number; color: string; path: Path2D }[];
  /** 走勢線的每一格（格子座標）；前 hit 格在蛋的外面，後面沿著裂縫 */
  private readonly steps: [number, number][] = [];
  private readonly hit: number;
  private readonly px: number;
  private readonly wipe: { size: number; cells: { x: number; y: number; at: number }[] };

  constructor(
    canvas: HTMLCanvasElement,
    w: number,
    h: number,
    ratio: number,
  ) {
    this.w = w;
    this.h = h;
    // 大螢幕不用畫到最細，免得舊電腦跟不上
    this.dpr = Math.min(ratio, 2.5, Math.max(1, Math.sqrt(6e6 / (w * h))));
    canvas.width = Math.round(w * this.dpr);
    canvas.height = Math.round(h * this.dpr);
    this.ctx = canvas.getContext('2d')!;
    this.layout = introLayout(w, h);
    const { to, from, title } = this.layout;
    this.letters = new Letters(Math.max(to.s, from.s) * this.dpr, [COLORS.shell, COLORS.chick]);
    this.rain = this.paintRain();
    this.titles = TITLE.map((b) => {
      const k = title.s * this.dpr;
      const x = Math.floor(b.box[0] * k);
      const y = Math.floor(b.box[1] * k);
      const { canvas: c, ctx } = sheet(Math.ceil(b.box[2] * k) + 2, Math.ceil(b.box[3] * k) + 2);
      ctx.setTransform(k, 0, 0, k, -x, -y);
      ctx.fillStyle = COLORS.orange;
      ctx.fill(new Path2D(b.fill));
      ctx.fillStyle = COLORS.ground;
      ctx.fill(new Path2D(b.ink));
      return { canvas: c, x: x + title.x * this.dpr, y: y + title.y * this.dpr };
    });
    this.words = (this.layout.shape === 'tall' ? [] : this.layout.shape === 'wide' ? WORDS : WORDS.slice(0, 1)).map(([x, y, bw, bh, color, d]) => ({
      x,
      y,
      w: bw,
      h: bh,
      color: COLORS[color],
      path: new Path2D(d),
    }));

    // 走勢線用和標題一樣的方格畫
    this.px = Math.max(9.2, 4.4 / from.s);
    const line = this.layout.trail;
    this.trace(line);
    this.hit = this.steps.length;
    this.trace(CRACK.map((_, i) => crackPoint(i)));

    // 收場：橘色方塊從「殼」那一塊往外鋪滿
    const size = Math.ceil(Math.max(w, h) / 18);
    const cx = (TITLE[1].box[0] + TITLE[1].box[2] / 2) * title.s + title.x;
    const cy = (TITLE[1].box[1] + TITLE[1].box[3] / 2) * title.s + title.y;
    const far = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy)) + size;
    const cells: { x: number; y: number; at: number }[] = [];
    for (let y = 0; y < h; y += size) {
      for (let x = 0; x < w; x += size) {
        const d = Math.hypot(x + size / 2 - cx, y + size / 2 - cy) / far;
        cells.push({ x, y, at: d * 0.78 + noise(x, y) * 0.22 });
      }
    }
    this.wipe = { size, cells };
  }

  /** 把折線變成一格一格的方塊（轉彎時走樓梯，不留斜角的縫） */
  private trace(points: [number, number][]) {
    const cell = ([x, y]: [number, number]): [number, number] => [Math.round(x / this.px), Math.round(y / this.px)];
    for (let i = 1; i < points.length; i++) {
      const [ax, ay] = cell(points[i - 1]);
      const [bx, by] = cell(points[i]);
      const n = Math.max(Math.abs(bx - ax), Math.abs(by - ay), 1);
      for (let j = 0; j <= n; j++) {
        const x = Math.round(mix(ax, bx, j / n));
        const y = Math.round(mix(ay, by, j / n));
        const last = this.steps[this.steps.length - 1];
        if (last && last[0] === x && last[1] === y) continue;
        if (last && last[0] !== x && last[1] !== y) this.steps.push([x, last[1]]);
        this.steps.push([x, y]);
      }
    }
  }

  /** 背景的斜線、虛線和圓點：先畫好一張，左右、上下不夠時接著重複 */
  private paintRain(): HTMLCanvasElement {
    const { rain, to, shape } = this.layout;
    const { canvas, ctx } = sheet(this.w * this.dpr, this.h * this.dpr);
    const k = rain.s * this.dpr;
    const small = 8.36 / CELL_W;
    const ink = new Letters(k * small, [COLORS.rain, COLORS.orange]);
    // 直的畫面排得比較密，蛋的後面要空出來
    const ex = (EGG_BOX.x + EGG_BOX.w / 2) * to.s + to.x;
    const ey = (EGG_BOX.y + EGG_BOX.h / 2) * to.s + to.y;
    const clear = (x: number, y: number) => shape === 'tall' && ((x - ex) / (EGG_BOX.w * to.s * 0.52)) ** 2 + ((y - ey) / (EGG_BOX.h * to.s * 0.53)) ** 2 < 1;
    const tile = (fn: (ox: number, oy: number) => void) => {
      const x0 = Math.floor(-rain.x / rain.s / ART_W);
      const x1 = Math.floor((this.w - rain.x) / rain.s / ART_W);
      const y0 = Math.floor(-rain.y / rain.s / ART_H);
      const y1 = Math.floor((this.h - rain.y) / rain.s / ART_H);
      for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) fn(i * ART_W, j * ART_H);
    };
    const row = (color: string, x: number, y: number, step: number, text: string) => {
      const sy = y * rain.s + rain.y;
      if (sy < -40 || sy > this.h + 10) return;
      for (let i = 0; i < text.length; i++) {
        const sx = (x + i * step) * rain.s + rain.x;
        if (text[i] === ' ' || sx < -20 || sx > this.w + 10 || clear(sx, sy)) continue;
        ink.put(ctx, color, text[i], sx * this.dpr, sy * this.dpr, k * small);
      }
    };
    tile((ox, oy) => {
      ctx.globalAlpha = 0.8;
      for (const [x, y, text] of RAIN) row(COLORS.rain, x + ox, y + oy, 8.36, text);
      ctx.globalAlpha = 1;
      for (const [x, y, text] of DOTS) row(COLORS.orange, x + ox - CELL_W * small * 0.5, y + oy - CELL_H * small * 0.6, 22.4, text);
    });
    return canvas;
  }

  /** 畫出第 t 毫秒的樣子；out 是收場走到哪裡（0 到 1） */
  draw(t: number, out = 0) {
    const { ctx, dpr } = this;
    const { from, to } = this.layout;
    const hatch = t - DRAW_MS;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = COLORS.ground;
    ctx.fillRect(0, 0, this.w * dpr, this.h * dpr);

    ctx.globalAlpha = span(t, 0, 500);
    ctx.drawImage(this.rain, 0, 0);
    ctx.globalAlpha = 1;

    // 鏡頭：裂開時往前推
    const zoom = easeInOut(span(t, DRAW_MS - 260, DRAW_MS + 480));
    // 裂縫走完以後，蛋先抖幾下
    const shake = hatch < 0 && t > LINE_THROUGH ? (Math.floor(t / 45) % 2 ? 1 : -1) * mix(2, 6, span(t, LINE_THROUGH, DRAW_MS)) : 0;
    const s = mix(from.s, to.s, zoom) * dpr;
    const x = mix(from.x, to.x, zoom) * dpr + shake * s;
    const y = mix(from.y, to.y, zoom) * dpr;
    const put = (color: string, ch: string, c: number, r: number) =>
      this.letters.put(ctx, color, ch, (GRID_X + c * CELL_W) * s + x, (GRID_Y + r * CELL_H) * s + y, s);

    // 小雞身體淡淡的底色
    const back = (cells: Bit[], up: number) => {
      ctx.fillStyle = COLORS.chick;
      ctx.globalAlpha = 0.14;
      for (const b of cells) {
        if (b.r < 22) continue;
        const x0 = Math.round((GRID_X + b.c * CELL_W) * s + x);
        const y0 = Math.round((GRID_Y + (b.r + up) * CELL_H) * s + y);
        ctx.fillRect(x0, y0, Math.round((GRID_X + (b.c + 1) * CELL_W) * s + x) - x0, Math.round((GRID_Y + (b.r + up + 1) * CELL_H) * s + y) - y0);
      }
      ctx.globalAlpha = 1;
    };

    if (hatch < 0) this.drawShut(t, put);
    else this.drawOpen(hatch, put, back);
    this.drawLine(t, s, x, y);
    if (hatch > 0) this.drawWords(hatch);
    if (out > 0) {
      ctx.fillStyle = COLORS.login;
      const { size, cells } = this.wipe;
      for (const c of cells) if (c.at <= out) ctx.fillRect(Math.floor(c.x * dpr), Math.floor(c.y * dpr), Math.ceil(size * dpr) + 1, Math.ceil(size * dpr) + 1);
    }
  }

  /** 蛋由下往上一個字一個字排出來；走勢線經過的地方裂開 */
  private drawShut(t: number, put: (color: string, ch: string, c: number, r: number) => void) {
    const head = t < LINE_HIT ? -1 : mix(CRACK[0][0], CRACK[CRACK.length - 1][0], span(t, LINE_HIT, LINE_THROUGH));
    for (const b of SHUT_BITS) {
      const at = 60 + ((51 - b.r) / 36) * 720 + noise(b.c, b.r) * 260;
      if (t < at) continue;
      if (t < at + 110) put(COLORS.shell, SPARKS[Math.floor(noise(b.c + Math.floor(t / 40), b.r) * SPARKS.length)], b.c, b.r);
      else put(COLORS.shell, b.crack && b.c <= head ? b.crack : b.ch, b.c, b.r);
    }
  }

  /** 上半片蛋殼彈開，碎片飛出來，小雞探出頭 */
  private drawOpen(t: number, put: (color: string, ch: string, c: number, r: number) => void, back: (cells: Bit[], up: number) => void) {
    const lift = easeBack(span(t, 0, 520));
    const lidC = mix(LID_SHUT.col, 0, lift);
    const lidR = mix(LID_SHUT.row, 0, lift);
    const up = Math.round(mix(11, 0, easeBack(span(t, 90, 560))));
    // 站好以後眨一次眼
    const blink = t > 1150 && t < 1290;
    const seen = (b: Bit) => {
      const r = b.r + up;
      return r > lidR + 14.5 && (up === 0 || r < 30) && !SHELL_AT.has(r * 100 + b.c);
    };
    back(CHICK_BITS.filter(seen), up);
    for (const b of CHICK_BITS) if (seen(b)) put(COLORS.chick, b.ch, b.c, b.r + up);
    for (const b of FACE_BITS) if (seen(b)) put(COLORS.shell, blink && b.ch === 'o' ? '-' : b.ch, b.c, b.r + up);
    for (const b of SHELL_BITS) put(COLORS.shell, b.ch, b.c, b.r);
    for (const b of LID_BITS) put(COLORS.shell, b.ch, b.c + lidC, b.r + lidR);
    for (const b of DEBRIS_BITS) {
      const n = noise(b.c, b.r);
      const k = span(t, n * 160, 420 + n * 260);
      if (k <= 0) continue;
      const e = easeOut(k);
      // 停下來以後，零星幾個字會閃
      if (k === 1 && noise(b.c + Math.floor(t / 130), b.r) > 0.9) continue;
      const ch = k < 0.8 ? '*+#%&@'[Math.floor(noise(b.c + Math.floor(t / 50), b.r) * 6)] : b.ch;
      put(COLORS.shell, ch, mix(26 + (b.c - 26) * 0.35, b.c, e), mix(29.5, b.r, e));
    }
  }

  private drawLine(t: number, s: number, x: number, y: number) {
    if (t < LINE_FROM || t > DRAW_MS + 70) return;
    const { ctx, steps, hit, px } = this;
    const approach = easeInOut(span(t, LINE_FROM, LINE_HIT));
    const end = t < LINE_HIT ? Math.round(hit * approach) : Math.round(mix(hit, steps.length, span(t, LINE_HIT, LINE_THROUGH)));
    // 線走完以後，尾巴收進蛋裡
    const start = Math.round(hit * easeInOut(span(t, LINE_THROUGH - 160, DRAW_MS - 60)));
    const d = Math.ceil(px * s);
    const box = (i: number, grow: number) => {
      const [cx, cy] = steps[i];
      ctx.fillRect(Math.round((cx - 0.5 - grow) * px * s + x), Math.round((cy - 0.5 - grow) * px * s + y), d + Math.round(grow * 2 * px * s), d + Math.round(grow * 2 * px * s));
    };
    const flash = t > LINE_THROUGH && Math.floor((t - LINE_THROUGH) / 60) % 2 === 1;
    ctx.fillStyle = flash || t >= DRAW_MS ? COLORS.shell : COLORS.orange;
    for (let i = start; i < end; i++) box(i, 0);
    if (end > 0 && end < steps.length) {
      ctx.fillStyle = COLORS.shell;
      box(end - 1, 0.6);
    }
  }

  private drawWords(t: number) {
    const { ctx, dpr } = this;
    const { title } = this.layout;
    // 其他的字從左到右一行一行打出來
    ctx.save();
    const k = title.s * dpr;
    ctx.setTransform(k, 0, 0, k, title.x * dpr, title.y * dpr);
    this.words.forEach((b, i) => {
      const at = 420 + i * 70;
      if (t <= at) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(b.x - 4, b.y - 4, (b.w + 8) * span(t, at, at + 380), b.h + 8);
      ctx.clip();
      ctx.fillStyle = b.color;
      ctx.fill(b.path);
      ctx.restore();
    });
    ctx.restore();
    this.titles.forEach((b, i) => {
      const k = span(t, TITLE_AT[i], TITLE_AT[i] + 200);
      if (k <= 0) return;
      if (k === 1) {
        ctx.drawImage(b.canvas, b.x, b.y);
        return;
      }
      // 還沒對齊的畫面：切成一條一條左右錯開，再慢慢歸位
      const beat = Math.floor(k * 4);
      const rows = 9;
      const high = Math.ceil(b.canvas.height / rows);
      for (let j = 0; j < rows; j++) {
        const at = j * high;
        const part = Math.min(high, b.canvas.height - at);
        if (part <= 0 || (beat === 0 && noise(i, j) > 0.6)) continue;
        const shift = (noise(i * 10 + beat, j) - 0.5) * b.canvas.width * 0.34 * (1 - beat / 4);
        ctx.drawImage(b.canvas, 0, at, b.canvas.width, part, b.x + shift, b.y + at, b.canvas.width, part);
      }
    });
  }
}
