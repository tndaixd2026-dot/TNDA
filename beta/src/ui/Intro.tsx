// 登入頁的開場動畫：走勢線一路往上爬，捲成一顆殼，再接到橘底的登入頁。
// 主題是「這個殼以！」，畫面上沒有任何人的姓名或資料，也不用跟伺服器要東西。
//
// - 隨時可以按「跳過」、Esc 或點畫面跳過；每個分頁只播一次（網址加 ?intro=1 會再播一次）
// - 系統設定「減少動態效果」時不播
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { THEME } from './common.tsx';
import { introArt } from './introArt.ts';
import { reducedMotion } from './motion.ts';

const SEEN_KEY = 'lab.introSeen';
/** 畫線、殼和標題停留、收場 */
const DRAW_MS = 1900;
const SHELL_MS = 1700;
const OUT_MS = 640;

export function shouldPlayIntro(): boolean {
  const params = new URLSearchParams(location.search);
  // 從助教後台過來登入的，不用再看一次
  if (params.has('login')) return false;
  const q = params.get('intro');
  if (q === '0') return false;
  if (q === '1') return true;
  if (reducedMotion()) return false;
  try {
    return sessionStorage.getItem(SEEN_KEY) !== '1';
  } catch {
    return true;
  }
}

function markSeen() {
  try {
    sessionStorage.setItem(SEEN_KEY, '1');
  } catch {
    // 私密瀏覽：下次再播一次也沒關係
  }
}

const easeInOut = (k: number) => 0.5 - Math.cos(Math.PI * k) / 2;

type Stage = 'draw' | 'shell' | 'out';

export function Intro({ onDone }: { onDone: () => void }) {
  const [stage, setStage] = useState<Stage>('draw');
  const done = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  // 轉手機方向時重新算圖，播到哪裡就從哪裡繼續
  const [{ w, h }, setSize] = useState(() => ({ w: innerWidth, h: innerHeight }));
  const art = useMemo(() => introArt(w, h), [w, h]);
  const progress = useRef(0);
  const trail = useRef<SVGPathElement>(null);
  const spiral = useRef<SVGPathElement>(null);
  const head = useRef<SVGPathElement>(null);
  const candles = useRef<SVGGElement>(null);

  function finish() {
    if (done.current) return;
    done.current = true;
    markSeen();
    setStage('out');
    setTimeout(onDone, OUT_MS);
  }

  useLayoutEffect(() => {
    const measure = () => {
      const el = root.current;
      if (el && el.clientWidth && el.clientHeight) setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 畫線：走勢線畫完接著畫螺線，白色星芒走在最前面，經過的地方長出 K 棒
  useLayoutEffect(() => {
    const a = trail.current;
    const b = spiral.current;
    if (!a || !b) return;
    const la = a.getTotalLength();
    const lb = b.getTotalLength();
    const bars = [...(candles.current?.children ?? [])];
    const paint = (k: number) => {
      const at = (la + lb) * k;
      a.style.strokeDasharray = `${la}`;
      a.style.strokeDashoffset = `${Math.max(0, la - at)}`;
      b.style.strokeDasharray = `${lb}`;
      b.style.strokeDashoffset = `${Math.min(lb, Math.max(0, la + lb - at))}`;
      // 線還沒畫到時，圓頭線段會露出一個點
      b.style.visibility = at > la ? 'visible' : 'hidden';
      const p = at <= la ? a.getPointAtLength(at) : b.getPointAtLength(at - la);
      head.current?.setAttribute('transform', `translate(${p.x} ${p.y})`);
      bars.forEach((el, i) => el.classList.toggle('intro-candle-on', p.x >= art.candles[i].x || at > la));
    };
    paint(easeInOut(progress.current));
    if (progress.current >= 1) return;
    const from = progress.current;
    let start = 0;
    let raf = requestAnimationFrame(function tick(t) {
      // 從第一個真的畫出來的影格開始算，網頁還在載入字型時不會跳掉前半段
      start ||= t;
      const k = Math.min(1, from + (t - start) / DRAW_MS);
      progress.current = k;
      paint(easeInOut(k));
      if (k < 1) raf = requestAnimationFrame(tick);
      else if (!done.current) setStage('shell');
    });
    return () => cancelAnimationFrame(raf);
  }, [art]);

  // 分頁在背景時 requestAnimationFrame 會停：時間到就直接收場
  useEffect(() => {
    const id = setTimeout(finish, DRAW_MS + SHELL_MS + 3000);
    return () => clearTimeout(id);
  }, []);

  useEffect(() => {
    if (stage !== 'shell') return;
    const id = setTimeout(finish, SHELL_MS);
    return () => clearTimeout(id);
  }, [stage]);

  const cover = Math.ceil((Math.hypot(Math.max(art.center.x, w - art.center.x), Math.max(art.center.y, h - art.center.y)) * 2.3) / 100);

  return (
    <div ref={root} class={`intro intro-stage-${stage}`} onClick={finish} role="presentation">
      <svg class="intro-art" viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        <g class="intro-chart">
          <g ref={candles}>
            {art.candles.map((c) => (
              <g key={c.x} class={`intro-candle${c.up ? ' intro-candle-up' : ''}`}>
                <line x1={c.x} x2={c.x} y1={c.top} y2={c.bottom} />
                <rect x={c.x - c.width / 2} y={c.y} width={c.width} height={c.height} />
              </g>
            ))}
          </g>
          <path ref={trail} class="intro-trail" d={art.trail} />
        </g>
        <g class="intro-shell">
          <path class="intro-fill" d={art.shell} />
          {art.chambers.map((d, i) => (
            <path key={d} class="intro-chamber" d={d} style={{ '--i': i }} />
          ))}
          <path ref={spiral} class="intro-spiral" d={art.spiral} />
        </g>
        <path ref={head} class="intro-head" d="M0-13 3.4-3.4 13 0 3.4 3.4 0 13-3.4 3.4-13 0-3.4-3.4Z" />
      </svg>
      {stage !== 'draw' && (
        <div class="intro-words" style={{ top: `${art.titleTop}px` }}>
          <span class="intro-title">
            {[...THEME].map((c, i) => (
              <span key={i} class={c === '殼' ? 'intro-ke' : undefined} style={{ '--i': i }}>
                {c}
              </span>
            ))}
          </span>
          <span class="intro-sub">115-1 期末提報</span>
        </div>
      )}
      <div class="intro-wipe" style={{ left: `${art.center.x}px`, top: `${art.center.y}px`, '--cover': cover }} />
      <button
        type="button"
        class="intro-skip"
        onClick={(e) => {
          e.stopPropagation();
          finish();
        }}
      >
        跳過
      </button>
    </div>
  );
}
