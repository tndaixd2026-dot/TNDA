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
import '../styles/placement.css';
import '../styles/console.css';
import '../styles/envelope.css';
import './demo.css';
import { storageGet } from '../api.ts';
import { useToast } from '../ui/common.tsx';
import { Bar } from './Bar.tsx';
import { boot, capability, restartDownloads, type Progress, type SyncStatus } from './engine.ts';
import { SCENE_NAME } from './constants.ts';

const PAGES: Page[] = ['home', 'admin', 'screen'];
const TITLES: Record<Page, string> = { home: '這個殼以！', admin: '助教後台｜這個殼以！', screen: '場控台｜這個殼以！' };
const mb = (n: number) => (n / 1_000_000).toFixed(1);
/** 下載這麼久沒有進度，就讓人可以自己按「再試一次」 */
const STUCK_MS = 6000;

/** 正在頁面裡打字（換掉整份資料時不能把他踢掉） */
function typing(): boolean {
  const el = document.activeElement;
  return !!el?.closest('.demo-page') && (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !/^(button|submit|checkbox|radio|range|file)$/.test(el.type)));
}

/** 後台的流程清單會把「現在」那一格捲進畫面，往上找能捲的外層；正式版只會找到清單自己，
    示範版會找到整頁，手機按一下就跳到最下面。整頁的捲動位置不給頁面直接改（window.scrollTo 照常） */
function keepPut(el: HTMLDivElement) {
  const own = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  if (own?.get) Object.defineProperty(el, 'scrollTop', { configurable: true, get: own.get, set: () => undefined });
}

function hashPage(): Page | null {
  const name = location.hash.slice(1);
  return PAGES.find((p) => p === name) ?? null;
}
/** 重新整理後回到同一頁：外框重新整理時網址的 # 會不見，所以另外記在這個分頁裡 */
const PAGE_KEY = 'demo.page';
function firstPage(): Page {
  const last = sessionStorage.getItem(PAGE_KEY);
  return hashPage() ?? PAGES.find((p) => p === last) ?? 'home';
}

function App() {
  const [state, setState] = useState<'load' | 'prepare' | 'ready' | 'error' | 'dead'>('load');
  const [progress, setProgress] = useState<Progress>({ loaded: 0, total: 0, retrying: false });
  const [stuck, setStuck] = useState(false);
  const [detail, setDetail] = useState('');
  const [sync, setSync] = useState<SyncStatus>('wait');
  // nonce：同一頁換了身分、或整份資料被別台裝置換掉時，讓頁面重新開始
  const [view, setView] = useState<{ page: Page; nonce: number }>(() => ({ page: firstPage(), nonce: 0 }));
  const [ask, setAsk] = useState<Ask | null>(null);
  const toast = useToast();
  const scroller = useRef<HTMLDivElement | null>(null);
  const setScroller = useRef((el: HTMLDivElement | null) => {
    scroller.current = el;
    if (el) keepPut(el);
  }).current;

  function start() {
    setState('load');
    boot({
      onProgress: setProgress,
      onDownloaded: () => setState('prepare'),
      onStatus: setSync,
      // 整份資料換掉了：大螢幕和已經登入的頁面重新開始，免得把舊的內容存回去；後台自己會重抓，登入頁不用動。
      // 正在打字的人不重新開始，只叫頁面重抓一次（和恢復連線時一樣）
      onReplaced: () => {
        if (typing()) window.dispatchEvent(new Event('online'));
        else setView((v) => (v.page === 'screen' || (v.page === 'home' && storageGet('lab.token')) ? { ...v, nonce: v.nonce + 1 } : v));
      },
      onRestarted: (scene) => toast.show(`上次的時間已經過了，重新開始「${SCENE_NAME[scene] ?? '提報現場'}」`),
      onDead: () => setState('dead'),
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
    sessionStorage.setItem(PAGE_KEY, view.page);
    scroller.current?.scrollTo(0, 0);
  }, [view]);

  // 下載停住了沒有
  useEffect(() => {
    setStuck(false);
    if (state !== 'load') return;
    const id = setTimeout(() => setStuck(true), STUCK_MS);
    return () => clearTimeout(id);
  }, [state, progress.loaded]);

  if (state === 'dead') {
    return (
      <main class="demo-boot" data-demo-ui>
        <div class="demo-boot-box">
          <h1>停住了</h1>
          <p role="alert">重新載入就會回到剛才的地方</p>
          <button type="button" class="demo-retry" autoFocus onClick={() => location.reload()}>
            重新載入
          </button>
        </div>
      </main>
    );
  }
  if (state !== 'ready') {
    const slow = state === 'load' && (stuck || progress.retrying);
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
              <p class="demo-boot-text" role="status">
                {state !== 'load' ? '正在準備假資料' : slow ? '網路停住了，正在重試' : '第一次打開要下載，之後就不用了'}
              </p>
              {state === 'load' && (
                <p class="demo-boot-size">
                  {mb(progress.loaded)} / {mb(progress.total)} MB
                </p>
              )}
              {slow && (
                <button type="button" class="demo-retry" onClick={restartDownloads}>
                  再試一次
                </button>
              )}
            </>
          )}
        </div>
      </main>
    );
  }

  return (
    <div class="demo-root">
      <Bar page={view.page} go={go} notify={toast.show} sync={sync} />
      <div class={`demo-page demo-page-${view.page}`} ref={setScroller} key={`${view.page}-${view.nonce}`}>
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
