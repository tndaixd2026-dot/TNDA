// 登入頁的開場動畫：主視覺那顆文字符號排成的蛋，走勢線爬上來撞出裂縫，小雞從蛋殼裡冒出來，再接到橘底的登入頁。
// 畫面在 introScene.ts。沒有任何人的姓名或資料，也不用跟伺服器要東西。
//
// - 隨時可以按「跳過」、Esc 或點畫面跳過；每個分頁只播一次（網址加 ?intro=1 會再播一次）
// - 系統設定「減少動態效果」時不播
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { DRAW_MS, HATCH_MS, IntroScene, OUT_MS } from './introScene.ts';
import { reducedMotion } from './motion.ts';

const SEEN_KEY = 'lab.introSeen';
/** 方塊鋪滿畫面要多久；剩下的時間整片淡出，露出登入頁 */
const WIPE_MS = 420;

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

type Stage = 'draw' | 'hatch' | 'out';

export function Intro({ onDone }: { onDone: () => void }) {
  const [stage, setStage] = useState<Stage>('draw');
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const percent = useRef<HTMLSpanElement>(null);
  /** 播到第幾毫秒、收場從第幾毫秒開始（null＝還沒收場） */
  const at = useRef({ t: 0, out: null as number | null });

  function finish() {
    if (at.current.out !== null) return;
    at.current.out = at.current.t;
    markSeen();
    setStage('out');
    setTimeout(onDone, OUT_MS);
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish();
    };
    window.addEventListener('keydown', onKey);
    // 分頁在背景時 requestAnimationFrame 會停：時間到就直接收場
    const late = setTimeout(finish, DRAW_MS + HATCH_MS + 3000);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearTimeout(late);
    };
  }, []);

  useLayoutEffect(() => {
    const box = root.current;
    const board = canvas.current;
    if (!box || !board) return;
    let scene: IntroScene | null = null;
    // 轉手機方向時重新排版，播到哪裡就從哪裡繼續
    const build = () => {
      try {
        scene = new IntroScene(board, box.clientWidth || innerWidth, box.clientHeight || innerHeight, devicePixelRatio || 1);
      } catch {
        // 畫不出來就不要擋住登入
        finish();
      }
    };
    build();
    let last = 0;
    let raf = requestAnimationFrame(function tick(now) {
      const p = at.current;
      // 卡住的那一格不算進去，不會一下子跳掉一大段
      p.t += last ? Math.min(100, now - last) : 0;
      last = now;
      scene?.draw(p.t, p.out === null ? 0 : Math.min(1, (p.t - p.out) / WIPE_MS));
      if (p.out === null) {
        if (percent.current) percent.current.textContent = `${Math.min(99, Math.round((p.t / DRAW_MS) * 100))}%`.padStart(4);
        if (p.t >= DRAW_MS) setStage('hatch');
        if (p.t >= DRAW_MS + HATCH_MS) finish();
      }
      raf = requestAnimationFrame(tick);
    });
    window.addEventListener('resize', build);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', build);
    };
  }, []);

  return (
    <div ref={root} class={`intro intro-stage-${stage}`} onClick={finish} role="presentation">
      <canvas ref={canvas} class="intro-art" aria-hidden="true" />
      <p class="intro-status" aria-hidden="true">
        {stage === 'draw' ? (
          <>
            &gt; incubate.exe <span ref={percent}>{'  0%'}</span>
          </>
        ) : (
          '> HATCH_SUCCESS_'
        )}
      </p>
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
