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
