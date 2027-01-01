// 把一整個資料夾的網頁（index.html＋很多個 js）包成一個檔案，才能存成一筆資料、在後台用 iframe 打開。

export type PageFiles = Record<string, string>;

/** 放進 <script> 裡的文字不能出現 </script 或 <!--，不然會提早結束 */
const safeScript = (code: string) => code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const safeJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/**
 * index.html 裡直接寫的 <script src="x.js"> 換成內容；
 * 程式之後才載入的 js（例如 3D 的部分）放在最前面的表裡，載入時改從表裡拿。
 */
export function bundlePage(files: PageFiles): string {
  const names = Object.keys(files);
  const pages = names.filter((n) => /\.html?$/i.test(n));
  const entry = files['index.html'] !== undefined ? 'index.html' : pages.length === 1 ? pages[0] : null;
  if (entry === null) throw new Error('找不到 index.html，請把整個資料夾的檔案一起選');
  const inlined = new Set<string>();
  const missing: string[] = [];
  const html = files[entry].replace(/<script\b([^>]*?)\ssrc="([^":?#]+)"([^>]*)>\s*<\/script>/gi, (tag, before: string, src: string, after: string) => {
    const name = src.replace(/^\.\//, '');
    if (files[name] === undefined) {
      missing.push(name);
      return tag;
    }
    inlined.add(name);
    return `<script${before}${after}>${safeScript(files[name])}\n</script>`;
  });
  // 之後才載入的檔案在程式裡是用字串寫檔名
  for (const m of html.matchAll(/'([\w-]+\.js)'/g)) if (files[m[1]] === undefined && !missing.includes(m[1])) missing.push(m[1]);
  if (missing.length > 0) throw new Error(`少了 ${missing.join('、')}，請把整個資料夾的檔案一起選`);
  const later = Object.fromEntries(names.filter((n) => /\.js$/i.test(n) && !inlined.has(n)).map((n) => [n, files[n]]));
  if (Object.keys(later).length === 0) return html;
  const boot = `<script>{const F=${safeJson(later)},P=HTMLScriptElement.prototype,D=Object.getOwnPropertyDescriptor(P,'src');Object.defineProperty(P,'src',{configurable:true,enumerable:true,get(){return D.get.call(this)},set(v){const f=F[String(v).replace(/^\\.\\//,'')];D.set.call(this,f===undefined?v:URL.createObjectURL(new Blob([f],{type:'text/javascript'})))}})}</script>`;
  // 換字串時用函式：內容裡的 $ 才不會被當成特殊符號
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (h) => h + boot) : boot + html;
}

/** 在頁面自己的程式之前先放幾個全域變數，例如 { EMBED: true } → window.EMBED=true */
export function withGlobals(html: string, globals: Record<string, unknown>): string {
  const flag = `<script>${Object.entries(globals)
    .map(([k, v]) => `window.${k}=${safeJson(v)}`)
    .join(';')}</script>`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (h) => h + flag) : flag + html;
}

/** 另外加一段樣式（排在頁面自己的前面，要蓋過去就寫 !important） */
export function withStyle(html: string, css: string): string {
  if (!css) return html;
  const tag = `<style>${css}</style>`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (h) => h + tag) : tag + html;
}

/** data.js 裡的真名：學生、業師、工作人員。格式變了讀不出來就丟錯，免得名字跟著上電視 */
function realNames(data: string): Map<string, string> {
  const block = (name: string) => {
    // 「const A = 4, JUDGES = […];」這種接在別的後面的也算。一定要找到「];」才停：名單裡一列一列的「],」不是結尾
    const m = new RegExp(`(?:const|,)\\s+${name}\\s*=\\s*\\[([\\s\\S]*?)\\];`).exec(data);
    if (!m) throw new Error(`data.js 裡找不到 ${name}，電視版沒有更新`);
    return m[1];
  };
  const out = new Map<string, string>();
  const add = (label: string, list: string[]) => {
    for (const n of list) if (n && !out.has(n)) out.set(n, `${label}${out.size + 1}`);
  };
  add('學生', [...block('STUDENTS').matchAll(/\[\s*'([^']*)'/g)].map((m) => m[1]));
  if (out.size === 0) throw new Error('data.js 裡讀不到學生名單，電視版沒有更新');
  add('業師', [...block('JUDGES').matchAll(/'([^']*)'/g)].map((m) => m[1]));
  // 會到場但不坐評審桌的業師：一個名字或一串都可以，沒有這一行也可以
  if (/\bGUEST\s*=/.test(data)) {
    const m = /\bGUEST\s*=\s*(?:'([^']*)'|\[([^\]]*)\])\s*[;,]/.exec(data);
    if (!m) throw new Error('data.js 裡讀不出 GUEST，電視版沒有更新');
    add('業師', m[1] !== undefined ? [m[1]] : [...m[2].matchAll(/'([^']*)'/g)].map((x) => x[1]));
  }
  add('工作人員', [...block('STAFF').matchAll(/\[\s*'[^']*'\s*,\s*'([^']*)'/g)].map((m) => m[1]));
  return out;
}

/**
 * 中場休息投到電視的版本：打開就是電視模式（頁面看 window.TV）、真名換成代號、不含各組簡報。
 * 電視不用登入，所以這一份不能有任何人的名字。頁面還沒有電視模式就回傳 null。
 */
export function bundleTv(files: PageFiles): string | null {
  if (!Object.values(files).some((code) => code.includes('tv-ready'))) return null;
  // 名字長的先換，短的名字才不會換到長名字的一部分
  const names = [...realNames(files['data.js'] ?? '')].sort((a, b) => b[0].length - a[0].length);
  const clean: PageFiles = {};
  for (const [file, code] of Object.entries(files)) clean[file] = file === 'decks.js' ? '' : names.reduce((s, [name, alias]) => s.split(name).join(alias), code);
  return withGlobals(bundlePage(clean), { TV: true });
}

/**
 * 登入頁「現場模擬圖」的版本：不用登入就能看 3D 和 2D 道具圖，移到（點到）頭上才出現名字。
 * 各組簡報不放：那是同學的檔案，而且佔了整頁的三分之二，手機要載很久
 */
export function bundlePublic(files: PageFiles): string {
  return bundlePage('decks.js' in files ? { ...files, 'decks.js': '' } : files);
}

/**
 * 頁面從 CDN 拿的程式（3D 用的 three.js）一起包進去：中場那一刻網路慢也開得起來。
 * 抓不到就算了，頁面會自己去 CDN 拿。
 */
export async function withCdn(files: PageFiles, get: (url: string) => Promise<string>): Promise<PageFiles> {
  const urls = new Set(Object.values(files).flatMap((code) => code.match(/https:\/\/cdn\.jsdelivr\.net\/[\w@./-]+\.js/g) ?? []));
  const out = { ...files };
  for (const url of urls) {
    try {
      out[url] = await get(url);
    } catch {
      // 照原本的方式載入
    }
  }
  return out;
}
/** 抓一個 CDN 上的 js */
export async function getCdn(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  return res.text();
}
