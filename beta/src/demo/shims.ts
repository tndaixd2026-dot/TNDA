// 發佈的頁面放在沙盒裡：localStorage 可能丟例外；confirm／prompt 沒有作用；<a download> 會被擋；
// 不能連到 admin/、screen/ 這些路徑。這裡把它們換成在示範版裡能用的做法，頁面程式不用改。
// 一定要比其他模組先載入（main.tsx 的第一個 import）。

// ---------- 儲存空間：先放記憶體，能寫進瀏覽器就順便寫 ----------

const PREFIX = 'tnda-demo:';
type Listener = (key: string | null) => void;
const listeners = new Set<Listener>();

function makeStorage(kind: 'localStorage' | 'sessionStorage'): Storage {
  const mem = new Map<string, string>();
  let real: Storage | null = null;
  try {
    real = window[kind];
    for (let i = 0; i < real.length; i++) {
      const k = real.key(i)!;
      if (k.startsWith(PREFIX)) mem.set(k.slice(PREFIX.length), real.getItem(k) ?? '');
    }
  } catch {
    real = null;
  }
  const tell = (key: string | null) => listeners.forEach((fn) => fn(key));
  const attempt = (job: (s: Storage) => void) => {
    try {
      if (real) job(real);
    } catch {
      // 寫不進去：只留在記憶體
    }
  };
  return {
    get length() {
      return mem.size;
    },
    key: (i) => [...mem.keys()][i] ?? null,
    getItem: (k) => mem.get(String(k)) ?? null,
    setItem(k, v) {
      mem.set(String(k), String(v));
      attempt((s) => s.setItem(PREFIX + k, String(v)));
      tell(String(k));
    },
    removeItem(k) {
      mem.delete(String(k));
      attempt((s) => s.removeItem(PREFIX + k));
      tell(String(k));
    },
    clear() {
      for (const k of [...mem.keys()]) attempt((s) => s.removeItem(PREFIX + k));
      mem.clear();
      tell(null);
    },
  };
}

for (const kind of ['localStorage', 'sessionStorage'] as const) {
  try {
    const value = makeStorage(kind);
    Object.defineProperty(window, kind, { configurable: true, value });
  } catch {
    // 換不掉就用原本的（頁面自己有 try/catch）
  }
}

/** 登入、登出時通知（示範列要跟著標示目前的身分） */
export function onStorage(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---------- confirm／prompt ----------

export interface Ask {
  text: string;
  /** prompt 才有：預設值 */
  value?: string;
  done: (answer: string | null) => void;
}
let showAsk: ((ask: Ask) => void) | null = null;
export function onAsk(fn: (ask: Ask) => void) {
  showAsk = fn;
}

// 瀏覽器的 confirm() 是「停下來等答案」，網頁自己做不到。改成：第一次先當作取消，同時打開頁面內的確認框；
// 按了確定之後，把剛才那個動作（點按鈕、送出表單、選檔案）重做一次，這次直接給答案
let lastEvent: { target: EventTarget | null; type: string } | null = null;
const answers = new Map<string, string>();
for (const type of ['click', 'submit', 'change']) {
  document.addEventListener(
    type,
    (e) => {
      if ((e.target as Element | null)?.closest?.('[data-demo-ui]')) return;
      lastEvent = { target: e.target, type: e.type };
    },
    true,
  );
}
function replay(ev: typeof lastEvent) {
  const el = ev?.target;
  if (!(el instanceof HTMLElement) || !el.isConnected) return;
  if (ev!.type === 'submit' && el instanceof HTMLFormElement) {
    if (typeof el.requestSubmit === 'function') el.requestSubmit();
    else el.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  } else if (ev!.type === 'change') el.dispatchEvent(new Event('change', { bubbles: true }));
  else el.click();
}
function askInPage(text: string, value: string | undefined): string | null {
  const known = answers.get(text);
  if (known !== undefined) {
    answers.delete(text);
    return known;
  }
  const ev = lastEvent;
  showAsk?.({
    text,
    value,
    done: (answer) => {
      if (answer === null) return;
      answers.set(text, answer);
      replay(ev);
      // 沒有被用掉（畫面已經換了）就作廢，免得下次直接跳過確認
      setTimeout(() => answers.delete(text), 1000);
    },
  });
  return null;
}
window.confirm = (text) => askInPage(String(text ?? ''), undefined) !== null;
window.prompt = (text, value) => askInPage(String(text ?? ''), String(value ?? ''));
window.alert = (text) => showAsk?.({ text: String(text ?? ''), done: () => undefined });

// ---------- 下載 ----------

interface Downloads {
  save(req: { filename: string; data: Blob }): Promise<unknown>;
}
let downloads: Promise<Downloads | null> | null = null;
/** 早一點問平台有沒有下載功能：真的按下去時就不用等 */
export function prepareDownloads(ask: () => Promise<Downloads | null>) {
  downloads = ask();
}
let notice: ((text: string) => void) | null = null;
export function onNotice(fn: (text: string) => void) {
  notice = fn;
}

const blobs = new Map<string, Blob>();
const createUrl = URL.createObjectURL.bind(URL);
const revokeUrl = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = (obj: Blob | MediaSource) => {
  const url = createUrl(obj);
  if (obj instanceof Blob) blobs.set(url, obj);
  return url;
};
URL.revokeObjectURL = (url: string) => {
  blobs.delete(url);
  revokeUrl(url);
};

const passThrough = new WeakSet<HTMLAnchorElement>();
async function saveFile(link: HTMLAnchorElement, blob: Blob) {
  const { href, download } = link;
  const api = await Promise.race([downloads ?? Promise.resolve(null), new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
  if (!api) {
    // 平台沒有下載功能（或不是放在平台上）：照瀏覽器原本的方式
    const a = document.createElement('a');
    a.href = blobs.has(href) ? href : createUrl(blob);
    a.download = download;
    passThrough.add(a);
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  try {
    await api.save({ filename: download || 'file', data: blob });
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === 'declined') return;
    notice?.(code === 'rate_limited' ? '上一個檔案還沒存完，等一下再試' : '這裡不能存檔，請用電腦的瀏覽器打開再試');
  }
}

// ---------- 連結 ----------

export type Page = 'home' | 'admin' | 'screen';
let navigate: ((page: Page, opts: { intro?: boolean }) => void) | null = null;
export function onNavigate(fn: typeof navigate) {
  navigate = fn;
}

/** 頁面之間的相對連結 → 對應的頁；其他連結回傳 null */
export function pageOf(href: string): { page: Page; intro: boolean } | null {
  if (!href || /^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href)) return null;
  const [path, query = ''] = href.split('#')[0].split('?');
  const intro = /(^|&)intro=1(&|$)/.test(query);
  if (/(^|\/)admin\/?(index\.html)?$/.test(path)) return { page: 'admin', intro };
  if (/(^|\/)screen\/?(index\.html)?$/.test(path)) return { page: 'screen', intro };
  if (/^(\.{0,2}\/)*(index\.html)?$/.test(path)) return { page: 'home', intro };
  return null;
}

document.addEventListener(
  'click',
  (e) => {
    const link = (e.target as Element | null)?.closest?.('a');
    if (!link || e.defaultPrevented) return;
    const href = link.getAttribute('href') ?? '';
    if (link.hasAttribute('download')) {
      if (passThrough.has(link)) return;
      const blob = blobs.get(link.href);
      if (!blob) return;
      e.preventDefault();
      void saveFile(link, blob);
      return;
    }
    if (/^#./.test(href)) {
      // 頁內連結：自己捲過去，網址的 # 只留給切換頁面用
      e.preventDefault();
      const el = document.getElementById(decodeURIComponent(href.slice(1)));
      el?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      return;
    }
    const to = pageOf(href);
    if (!to) return;
    e.preventDefault();
    navigate?.(to.page, { intro: to.intro });
  },
  true,
);
