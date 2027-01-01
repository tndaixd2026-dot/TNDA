// 登入頁「現場模擬圖」和學生填道具擺位共用的 3D 頁面：存在資料庫（有真名，不能放進公開的 repo），打開時才讀。
import { useEffect, useMemo, useState } from 'preact/hooks';
import { withGlobals, withStyle } from '../../shared/bundle.ts';
import type { PlacementCodes, PlacementWorks } from '../../shared/placement.ts';
import { rpc } from '../api.ts';

interface PageData {
  updatedAt: number | null;
  html: string | null;
  /** 各組已經填好的擺位 */
  picks?: PlacementCodes;
  works?: PlacementWorks;
}
/** 看過一次就留著：同一份頁面不重新下載，只重問有沒有新版和新的擺位 */
let cached: PageData | null = null;

/** 網頁內容 → 可以給 iframe 用的網址；內容沒變就不換，不然整頁會重新載入 */
export function useBlobUrl(html: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (html === null) return setUrl(null);
    const next = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [html]);
  return url;
}

/**
 * on：要不要讀。globals：頁面打開前先放好的設定。css：另外加的樣式。
 * empty：讀到了，但還沒有人放上去
 */
export function useSitePage(on: boolean, globals: (page: Pick<PageData, 'picks' | 'works'>) => Record<string, unknown>, css = ''): { url: string | null; error: string | null; empty: boolean; retry: () => void } {
  const [page, setPage] = useState<PageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let again: ReturnType<typeof setTimeout> | null = null;
    setError(null);
    // 手機換基地台時常常剛好斷一次：自己再試一次才說讀不到
    const load = (left: number): Promise<void> => rpc<PageData>('lab_preview_page', { known: cached?.updatedAt ?? null }).then(
      (r) => {
        // 沒有新版時不會再傳內容：沿用手上的，只換擺位和作品名稱
        cached = r.updatedAt === null || r.html !== null ? r : { ...r, html: cached?.html ?? null };
        if (!stopped) setPage(cached);
      },
      (err: unknown) => {
        if (stopped) return;
        if (cached?.html) setPage(cached);
        else if (left > 0) again = setTimeout(() => void load(left - 1), 1000);
        else setError((err as Error).message);
      },
    );
    void load(1);
    return () => {
      stopped = true;
      if (again) clearTimeout(again);
    };
  }, [on, round]);
  const html = useMemo(() => (page?.html ? withStyle(withGlobals(page.html, globals(page)), css) : null), [page]);
  return { url: useBlobUrl(html), error, empty: page !== null && page.html === null, retry: () => setRound((n) => n + 1) };
}
