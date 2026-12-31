// 開場動畫的圖形：走勢線從左邊一路往上，最後捲成一顆殼（對數螺線，和鸚鵡螺一樣）。
// 只依畫面大小計算，沒有任何人的資料。

export interface Candle {
  x: number;
  /** 影線 */
  top: number;
  bottom: number;
  /** 棒身 */
  y: number;
  height: number;
  width: number;
  up: boolean;
}

export interface IntroArt {
  /** 走勢線（接到螺線的起點） */
  trail: string;
  /** 螺線 */
  spiral: string;
  /** 殼的外形（填色用） */
  shell: string;
  /** 殼裡面的隔間 */
  chambers: string[];
  candles: Candle[];
  /** 殼看起來的中心 */
  center: { x: number; y: number };
  /** 標題的上緣 */
  titleTop: number;
}

/** 螺線每轉一圈縮成 0.38 倍 */
const B = Math.log(1 / 0.38) / (2 * Math.PI);
const TURNS = 2.4;
/** 走勢的高低（0 = 起點、1 = 殼底）：整體往上，中間有漲有跌 */
const WALK = [0, 0.26, 0.12, 0.4, 0.24, 0.6, 0.44, 0.78, 0.62, 0.95, 0.82, 1];

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const n = (v: number) => Math.round(v * 10) / 10;

export function introArt(w: number, h: number): IntroArt {
  const r0 = clamp(Math.min(w * 0.33, h * 0.23), 62, 210);
  const center = { x: w / 2, y: Math.max(h * 0.38, r0 * 0.8 + 20) };
  // 螺線的軸心不在殼的正中間：往左上補回來
  const px = center.x - 0.15 * r0;
  const py = center.y - 0.19 * r0;
  /** 角度 0 在正下方，往右、往上、往左轉進去 */
  const at = (a: number) => {
    const r = r0 * Math.exp(-B * a);
    return [px + r * Math.sin(a), py + r * Math.cos(a)] as const;
  };
  const line = (from: number, to: number, first: 'M' | 'L') => {
    const steps = Math.max(2, Math.ceil(Math.abs(to - from) / (Math.PI / 24)));
    return Array.from({ length: steps + 1 }, (_, i) => {
      const [x, y] = at(from + ((to - from) * i) / steps);
      return `${i === 0 ? first : 'L'}${n(x)} ${n(y)}`;
    }).join('');
  };

  const [sx, sy] = at(0);
  const spiral = line(0, TURNS * 2 * Math.PI, 'M');
  // 殼口：從第二圈的底回到外圈的底，往左鼓一點
  const [ix, iy] = at(2 * Math.PI);
  const shell = `${line(0, 2 * Math.PI, 'M')}Q${n(ix - r0 * 0.24)} ${n((iy + sy) / 2)} ${n(sx)} ${n(sy)}Z`;
  const chambers: string[] = [];
  for (let a = 0.55; a < (TURNS - 1) * 2 * Math.PI - 0.2; a += 0.44) {
    const [x1, y1] = at(a);
    const [x2, y2] = at(a + 2 * Math.PI);
    const [qx, qy] = at(a + Math.PI * 2 * 0.5 - Math.PI + 0.3);
    chambers.push(`M${n(x1)} ${n(y1)}Q${n((qx * 0.62 + x2 * 0.38))} ${n(qy * 0.62 + y2 * 0.38)} ${n(x2)} ${n(y2)}`);
  }

  // 走勢線：寬螢幕多幾個轉折
  const walk = w < 620 ? WALK.slice(-8).map((v, _, all) => (v - all[0]) / (1 - all[0])) : WALK;
  const rise = clamp(h * 0.17, 48, 150);
  const x0 = -12;
  const pts = walk.map((v, i) => [x0 + ((sx - x0) * i) / (walk.length - 1), sy + rise * (1 - v)] as const);
  const trail = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${n(x)} ${n(y)}`).join('');
  const gap = (sx - x0) / (walk.length - 1);
  const candles = pts.slice(1).map(([x, y], i): Candle => {
    const prev = pts[i][1];
    const top = Math.min(prev, y);
    const height = Math.max(4, Math.abs(prev - y));
    return { x: n(x - gap / 2), y: n(top), height: n(height), top: n(top - 12), bottom: n(top + height + 12), width: n(Math.min(22, gap * 0.42)), up: y < prev };
  });

  return { trail, spiral, shell, chambers, candles, center, titleTop: n(sy + clamp(h * 0.035, 14, 36)) };
}
