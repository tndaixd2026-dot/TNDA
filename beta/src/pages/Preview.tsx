// 現場模擬圖：登入頁點進來看 1/14 現場的 3D 和 2D 道具圖，不用登入（網址 #3d、#2d，可以直接傳給別人）。
// 頁面存在資料庫（有學生和業師的名字，不能放進公開的 repo），打開時才讀，用沙盒 iframe 放。名字移到或點到頭上才出現。
import { useEffect, useRef, useState } from 'preact/hooks';
import { rpc } from '../api.ts';
import { PeerIcon } from '../ui/peer/icons.tsx';

interface PageData {
  updatedAt: number | null;
  html: string | null;
}
export type PreviewMode = '3d' | '2d';

/** 預覽版的資料庫在瀏覽器裡，沒有這一頁 */
export const HAS_PREVIEW = import.meta.env.MODE !== 'demo';

const fromHash = (): PreviewMode | null => {
  const h = location.hash.slice(1).toLowerCase();
  return HAS_PREVIEW && (h === '3d' || h === '2d') ? h : null;
};

/** 網址後面有沒有 #3d、#2d：手機按「上一頁」就會回到登入頁 */
export function usePreview(): PreviewMode | null {
  const [mode, setMode] = useState(fromHash);
  useEffect(() => {
    const on = () => setMode(fromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return mode;
}

/** 看過一次就留著，3D 和 2D 是同一份 */
let cached: PageData | null = null;

export function Preview({ mode }: { mode: PreviewMode }) {
  const [page, setPage] = useState<PageData | null>(cached);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const before = document.title;
    document.title = '現場模擬圖｜這個殼以！';
    title.current?.focus({ preventScroll: true });
    return () => {
      document.title = before;
    };
  }, []);

  useEffect(() => {
    let stopped = false;
    setError(null);
    rpc<PageData>('lab_preview_page', { known: cached?.updatedAt ?? null }).then(
      (r) => {
        if (stopped) return;
        if (r.updatedAt === null || r.html !== null) cached = r;
        setPage(cached);
      },
      (err: unknown) => !stopped && !cached?.html && setError((err as Error).message),
    );
    return () => {
      stopped = true;
    };
  }, [round]);

  const html = page?.html ?? null;
  useEffect(() => {
    if (html === null) return setUrl(null);
    const next = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [html]);

  return (
    <main class="pv">
      <header class="pv-bar">
        <a class="pv-back" href="#">
          <PeerIcon name="arrow" size={20} />
          回首頁
        </a>
        <h1 ref={title} tabIndex={-1}>
          現場模擬圖
        </h1>
        {url && (
          <p>
            <span class="pv-mouse">滑鼠移到頭上看名字</span>
            <span class="pv-touch">點人頭看名字</span>
          </p>
        )}
      </header>
      {url ? (
        <iframe key={mode} class="pv-frame" src={mode === '2d' ? `${url}#props` : url} title={mode === '2d' ? '1/14 現場的 2D 道具圖' : '1/14 現場的 3D 模擬'} sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" allow="fullscreen" />
      ) : (
        <div class="pv-note" role={error ? 'alert' : 'status'}>
          <p>{error ?? (page ? '模擬圖還沒放上來' : '載入中…')}</p>
          {error && (
            <button type="button" onClick={() => setRound(round + 1)}>
              再試一次
            </button>
          )}
        </div>
      )}
    </main>
  );
}
