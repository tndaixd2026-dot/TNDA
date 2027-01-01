// 道具擺位圖：把 3D 預演頁的「各組擺位」放進沙盒 iframe，學生在 2D 圖上挑擺法、拖動電視和鏡頭。
// 頁面和這裡用 postMessage 溝通：
//   頁面 → 這裡  set-ready 準備好了；set-missing 沒有這一組；set-change 打開後和每次改動後的代碼和文字
//   這裡 → 頁面  set-open 打開哪一組、從哪個代碼開始
import { useEffect, useRef, useState } from 'preact/hooks';
import { HAS_PREVIEW } from '../pages/Preview.tsx';
import { useSitePage } from './site-page.ts';

/** 多久沒有準備好（包括下載）就改用文字寫；先過幾秒就讓人可以自己選 */
const PATIENCE_MS = 20_000;
const SLOW_MS = 6_000;

export interface PlanChange {
  code: string;
  lines: string[];
}

export function PlacePlan({ stage, code, title, onChange, onFail }: { stage: string; /** 從哪個擺位開始；空字串是這一組的第一種擺法 */ code: string; title: string; onChange: (c: PlanChange) => void; onFail: () => void }) {
  const { url, error, empty } = useSitePage(HAS_PREVIEW, () => ({ EMBED: true }));
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const start = useRef(code);
  const change = useRef(onChange);
  change.current = onChange;
  const fail = useRef(onFail);
  fail.current = onFail;

  // 頁面讀不到、還沒放上去、太久沒反應
  const broken = !HAS_PREVIEW || error !== null || empty;
  useEffect(() => {
    if (broken) fail.current();
  }, [broken]);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (ready) return;
    const wait = setTimeout(() => setSlow(true), SLOW_MS);
    const late = setTimeout(() => fail.current(), PATIENCE_MS);
    return () => {
      clearTimeout(wait);
      clearTimeout(late);
    };
  }, [ready]);

  useEffect(() => {
    const on = (e: MessageEvent) => {
      const page = frame.current?.contentWindow;
      if (!page || e.source !== page) return;
      const d = (e.data ?? {}) as { type?: unknown; id?: unknown; code?: unknown; lines?: unknown };
      if (d.type === 'set-ready') page.postMessage({ type: 'set-open', id: stage, code: start.current }, '*');
      else if (d.type === 'set-missing') fail.current();
      else if (d.type === 'set-change' && d.id === stage && typeof d.code === 'string') {
        setReady(true);
        change.current({ code: d.code, lines: Array.isArray(d.lines) ? d.lines.filter((x): x is string => typeof x === 'string') : [] });
      }
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, [stage]);

  return (
    <div class="plc-plan">
      {url && <iframe ref={frame} class={`plc-frame${ready ? ' on' : ''}`} src={url} title={title} sandbox="allow-scripts" />}
      {!ready && (
        <div class="plc-wait">
          <p role="status">{slow ? '網路比較慢，擺位圖還在載入' : '擺位圖載入中…'}</p>
          {slow && (
            <button type="button" class="btn btn-outline" onClick={() => fail.current()}>
              先用文字寫
            </button>
          )}
        </div>
      )}
    </div>
  );
}
