// 示範版（npm run build:demo）的進入點：一個 index.html，用 #home、#admin、#screen 切換三個頁面。
import { onAsk, onNavigate, onNotice, prepareDownloads, type Ask, type Page } from './shims.ts';
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Admin } from '../pages/Admin.tsx';
import { Home } from '../pages/Home.tsx';
import { Screen } from '../pages/Screen.tsx';
import '../styles.css';
import '../styles/app.css';
import '../styles/login.css';
import '../styles/peer.css';
import '../styles/mentor.css';
import '../styles/admin-scores.css';
import '../styles/admin-extra.css';
import './demo.css';
import { storageGet } from '../api.ts';
import { useToast } from '../ui/common.tsx';
import { Bar } from './Bar.tsx';
import { boot, capability, type Progress, type SyncStatus } from './engine.ts';

/** 發佈後的網址（建置時給）；沒有就不顯示大螢幕的 QR code，免得掃到打不開的網址 */
declare const __DEMO_URL__: string;

const PAGES: Page[] = ['home', 'admin', 'screen'];
const TITLES: Record<Page, string> = { home: '這個殼以！', admin: '助教後台｜這個殼以！', screen: '大螢幕｜這個殼以！' };
const mb = (n: number) => (n / 1_000_000).toFixed(1);

function hashPage(): Page | null {
  const name = location.hash.slice(1);
  return PAGES.find((p) => p === name) ?? null;
}

function App() {
  const [state, setState] = useState<'load' | 'prepare' | 'ready' | 'error'>('load');
  const [progress, setProgress] = useState<Progress>({ loaded: 0, total: 0 });
  const [detail, setDetail] = useState('');
  const [sync, setSync] = useState<SyncStatus>('wait');
  // nonce：同一頁換了身分、或整份資料被別台裝置換掉時，讓頁面重新開始
  const [view, setView] = useState<{ page: Page; nonce: number }>(() => ({ page: hashPage() ?? 'home', nonce: 0 }));
  const [ask, setAsk] = useState<Ask | null>(null);
  const toast = useToast();
  const scroller = useRef<HTMLDivElement>(null);

  function start() {
    setState('load');
    boot({
      onProgress: setProgress,
      onDownloaded: () => setState('prepare'),
      onStatus: setSync,
      // 整份資料換掉了：大螢幕和已經登入的頁面重新開始，免得把舊的內容存回去；後台自己會重抓，登入頁不用動
      onReplaced: () =>
        setView((v) => (v.page === 'screen' || (v.page === 'home' && storageGet('lab.token')) ? { ...v, nonce: v.nonce + 1 } : v)),
    }).then(
      () => setState('ready'),
      (err) => {
        setDetail((err as Error)?.message ?? '');
        setState('error');
      },
    );
  }

  function go(page: Page) {
    setView((v) => ({ page, nonce: v.nonce + 1 }));
    try {
      if (hashPage() !== page) location.hash = page;
    } catch {
      // 網址改不了沒關係，畫面照樣切換
    }
  }

  useEffect(() => {
    start();
    onAsk(setAsk);
    onNotice((text) => toast.show(text, 'error'));
    onNavigate((page, { intro }) => {
      if (intro) {
        // 「看進場動畫」：登出並重播一次
        sessionStorage.removeItem('lab.introSeen');
        localStorage.removeItem('lab.token');
      }
      go(page);
    });
    prepareDownloads(() => capability('downloads'));
    const onHash = () => {
      const page = hashPage();
      if (page) setView((v) => (v.page === page ? v : { page, nonce: v.nonce + 1 }));
    };
    window.addEventListener('hashchange', onHash);
    // 頁面在捲動區裡，window.scrollTo 改成捲這個區塊
    const original = window.scrollTo;
    window.scrollTo = ((...a: [ScrollToOptions] | [number, number]) => {
      if (typeof a[0] === 'number') scroller.current?.scrollTo(a[0], a[1] ?? 0);
      else scroller.current?.scrollTo(a[0]);
    }) as typeof window.scrollTo;
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.scrollTo = original;
    };
  }, []);

  useEffect(() => {
    document.body.dataset.page = view.page === 'home' ? 'student' : view.page;
    document.title = TITLES[view.page];
    scroller.current?.scrollTo(0, 0);
  }, [view]);

  if (state !== 'ready') {
    const done = progress.total > 0 ? Math.min(1, progress.loaded / progress.total) : 0;
    return (
      <main class="demo-boot" data-demo-ui>
        <div class="demo-boot-box">
          <p class="demo-boot-tag">測試版 資料都是假的</p>
          <h1>這個殼以！</h1>
          {state === 'error' ? (
            <>
              <p role="alert">{typeof WebAssembly === 'undefined' ? '這個瀏覽器太舊，請換一台手機或用電腦打開' : '沒有載入成功，請再試一次'}</p>
              <button type="button" class="demo-retry" onClick={start}>
                再試一次
              </button>
              {detail && (
                <details class="demo-boot-detail">
                  <summary>一直開不起來？把這段傳給助教</summary>
                  <p>{detail}</p>
                </details>
              )}
            </>
          ) : (
            <>
              <div
                class="demo-progress"
                role="progressbar"
                aria-label="載入進度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(done * 100)}
              >
                <span style={{ width: `${done * 100}%` }} />
              </div>
              <p class="demo-boot-text">{state === 'load' ? `已下載 ${mb(progress.loaded)} / ${mb(progress.total)} MB` : '下載好了，正在準備假資料'}</p>
            </>
          )}
        </div>
      </main>
    );
  }

  return (
    <div class={`demo-root${__DEMO_URL__ ? '' : ' demo-no-url'}`}>
      <Bar page={view.page} go={go} notify={(t) => toast.show(t, 'error')} sync={sync} />
      <div class="demo-page" ref={scroller} key={`${view.page}-${view.nonce}`}>
        {view.page === 'screen' ? <Screen /> : view.page === 'admin' ? <Admin /> : <Home />}
      </div>
      {ask && <AskBox key={ask.text} ask={ask} onClose={() => setAsk(null)} />}
      {toast.node}
    </div>
  );
}

/** 代替瀏覽器的 confirm／prompt */
function AskBox({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const [value, setValue] = useState(ask.value ?? '');
  const isPrompt = ask.value !== undefined;
  const close = (answer: string | null) => {
    onClose();
    ask.done(answer);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div class="modal-backdrop" data-demo-ui onClick={(e) => e.target === e.currentTarget && close(null)}>
      <form
        class="modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="demo-ask"
        onSubmit={(e) => {
          e.preventDefault();
          close(value);
        }}
      >
        <h2 id="demo-ask" class="modal-title demo-ask-title">
          {ask.text}
        </h2>
        {isPrompt && (
          <input
            class="text-input"
            aria-labelledby="demo-ask"
            value={value}
            autoFocus
            maxLength={100}
            onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          />
        )}
        <div class="modal-actions">
          <button type="button" class="btn btn-lg btn-outline" autoFocus={!isPrompt} onClick={() => close(null)}>
            取消
          </button>
          <button type="submit" class="btn btn-lg btn-accent">
            確定
          </button>
        </div>
      </form>
    </div>
  );
}

const root = document.getElementById('app')!;
root.textContent = '';
render(<App />, root);
