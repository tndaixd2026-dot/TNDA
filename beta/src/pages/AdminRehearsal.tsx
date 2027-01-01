// 助教後台 ⑦ 3D 預演：1/14 現場的 3D 模擬。頁面本身存在資料庫（有學生姓名，不能放進公開的 repo），登入後台才拿得到。
// 用沙盒 iframe 打開：它碰不到這個網站的登入資料。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { bundlePage, bundlePublic, bundleTv, getCdn, withCdn, withGlobals, type PageFiles } from '../../shared/bundle.ts';
import { pageGlobals, type AdminPlacement, type PlacementCodes, type PlacementWorks } from '../../shared/placement.ts';
import { taipeiDateTime } from '../../shared/score.ts';
import { rpc } from '../api.ts';
import { Card } from '../ui/common.tsx';
import { useBlobUrl } from '../ui/site-page.ts';
import type { AdminCtx } from './AdminLive.tsx';
import { goAdminTab } from './AdminScores.tsx';

interface PageData {
  updatedAt: number | null;
  html: string | null;
}
const DEMO = import.meta.env.MODE === 'demo';
/** 一份大約 2 MB：切分頁回來時沿用，沒有新版就不重新下載 */
let cached: PageData | null = null;
/** 從「道具擺位」按過來：打開頁面時直接看那一組 */
let openAt = '';
export function openRehearsal(hash: string) {
  openAt = hash;
  goAdminTab('rehearsal');
}

export function RehearsalTab({ ctx }: { ctx: AdminCtx }) {
  const { pw } = ctx;
  const [page, setPage] = useState<PageData | null>(cached);
  const [error, setError] = useState<string | null>(null);
  // 各組填好的擺位和作品名稱。第一次拿不到就先照頁面原本的打開（要說清楚），拿到再換
  const [filledIn, setFilledIn] = useState<{ picks: PlacementCodes; works: PlacementWorks } | null>(null);
  const [plain, setPlain] = useState(false);
  const [total, setTotal] = useState(0);
  const [hash] = useState(() => {
    const h = openAt;
    openAt = '';
    return h;
  });
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (DEMO) return;
    let stopped = false;
    setError(null);
    rpc<PageData>('lab_admin_page', { pw, page: 'rehearsal', known: cached?.updatedAt ?? null }).then(
      (r) => {
        if (stopped) return;
        // 沒有新版時不會再傳內容：沿用手上的
        if (r.updatedAt === null || r.html !== null) cached = r;
        setPage(cached);
      },
      (err: unknown) => !stopped && setError((err as Error).message),
    );
    return () => {
      stopped = true;
    };
  }, [pw, round]);

  useEffect(() => {
    if (DEMO) return;
    let stopped = false;
    let again: ReturnType<typeof setTimeout> | null = null;
    const load = (tries: number): Promise<void> =>
      rpc<AdminPlacement>('lab_admin_placement', { pw }).then(
        (r) => {
          if (stopped) return;
          setFilledIn({ picks: r.codes, works: r.works });
          setTotal(r.groups.length);
          setPlain(false);
        },
        () => {
          if (stopped) return;
          if (tries > 0) setPlain(true);
          again = setTimeout(() => void load(tries + 1), 2000);
        },
      );
    void load(0);
    return () => {
      stopped = true;
      if (again) clearTimeout(again);
    };
  }, [pw, round]);

  const html = page?.html ?? null;
  const url = useBlobUrl(useMemo(() => (html !== null && (filledIn !== null || plain) ? withGlobals(html, pageGlobals(filledIn ?? {})) : null), [html, filledIn, plain && filledIn === null]));
  const filled = Object.keys(filledIn?.picks ?? {}).length;

  async function upload(list: FileList | null) {
    if (!list || list.length === 0) return;
    setBusy(true);
    try {
      const files: PageFiles = {};
      for (const f of [...list]) if (/\.(html?|js)$/i.test(f.name)) files[f.name] = await f.text();
      const next = bundlePage(files);
      const tv = bundleTv(await withCdn(files, getCdn));
      const r = await rpc<{ updatedAt: number }>('lab_admin_page_save', { pw, page: 'rehearsal', html: next });
      cached = { updatedAt: r.updatedAt, html: next };
      setPage(cached);
      await rpc('lab_admin_page_save', { pw, page: 'public', html: bundlePublic(files) });
      if (tv !== null) await rpc('lab_admin_page_save', { pw, page: 'tv', html: tv });
      ctx.notify(tv !== null ? '換成新版了，登入頁的模擬圖和電視的中場畫面也一起更新' : '換成新版了，登入頁的模擬圖也一起更新。這一版沒有電視模式，電視的中場畫面沒有變');
    } catch (err) {
      ctx.notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  if (DEMO) {
    return (
      <Card>
        <p class="ads-text">3D 預演只放在正式網址的後台，這個預覽版看不到</p>
      </Card>
    );
  }

  const { tvScene, tvPage } = ctx.pub.event;
  return (
    <div class="rh">
      <section class="rh-tv" aria-labelledby="rh-tv-title">
        <div class="rh-tv-text">
          <h2 id="rh-tv-title">中場休息投到電視</h2>
          <p>{tvScene && tvPage === null ? '還沒有放上電視用的場景，按下面的「換新版」選檔案' : '電視平常放投資即時，中場休息時換成 3D 場景加倒數。電腦跑不動就關掉，會馬上回到原本的中場畫面'}</p>
        </div>
        <label class="rh-switch">
          <input type="checkbox" role="switch" checked={tvScene} disabled={ctx.busy} onChange={() => void ctx.act('lab_admin_tv', { on_off: !tvScene }, tvScene ? '電視中場不播 3D 了' : '電視中場會播 3D')} />
          播 3D 場景
        </label>
        <a class="btn ads-btn ads-ink" href="../screen/?tv" target="_blank" rel="noreferrer">
          打開電視畫面
        </a>
      </section>
      {error && (
        <div class="rh-note" role="alert">
          <span>{error}</span>
          <button type="button" class="btn ads-btn" onClick={() => setRound(round + 1)}>
            再試一次
          </button>
        </div>
      )}
      {!error && !page && <div class="loading">載入 3D 預演，大約 2 MB…</div>}
      {page && html === null && <p class="ads-text">還沒有放上 3D 預演，按下面的「換新版」選檔案</p>}
      {url && filledIn === null && (
        <p class="rh-note" role="status">
          各組填的擺位和作品名稱還沒載入，現在看到的是原本的，正在再試一次
        </p>
      )}
      {url && <iframe ref={frame} class="rh-frame" src={url + hash} title="1/14 期末提報 3D 預演" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads" allow="fullscreen; clipboard-write" />}
      <div class="rh-bar">
        {url && document.fullscreenEnabled && (
          <button type="button" class="btn ads-btn ads-ink" onClick={() => void frame.current?.requestFullscreen()}>
            全螢幕
          </button>
        )}
        {(page || error) && (
          <label class="btn ads-btn file-btn">
            {busy ? '上傳中…' : '換新版'}
            <input type="file" multiple accept=".html,.js" disabled={busy} onChange={(e) => {
              const el = e.target as HTMLInputElement;
              void upload(el.files).then(() => (el.value = ''));
            }} />
          </label>
        )}
        {page?.updatedAt != null && <span class="ads-note">{taipeiDateTime(page.updatedAt)} 更新。換新版時，把資料夾裡的檔案全部選起來</span>}
        {url && <span class="ads-note">在這裡拖動道具只是試看，不會存</span>}
        {url && filled > 0 && <span class="ads-note">{filled >= total ? '每一組都照他們填的擺' : `有 ${filled} 組照他們填的擺，其他組先用第一種擺法`}</span>}
      </div>
    </div>
  );
}
