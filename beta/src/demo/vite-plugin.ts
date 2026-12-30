// 示範版（vite --mode demo）建置用的 Vite 外掛，由 vite.config.ts 載入。正式版不會用到。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';
import type { DemoFile } from './assets.ts';

type Enc = DemoFile['enc'];

/** 讀出 PGlite 的三個檔案，依 enc 轉好格式；檔名帶內容雜湊，瀏覽器可以放心快取。
 *  dataAsWasm：內容不變，只把 pglite.data 取名成 .wasm（發佈的地方收 .wasm、不收 .data 時用） */
export function demoFiles(root: string, enc: Enc, dataAsWasm = false) {
  const dist = join(root, 'node_modules/@electric-sql/pglite/dist');
  return (
    [
      ['wasm', 'pglite.wasm'],
      ['data', 'pglite.data'],
      ['initdb', 'initdb.wasm'],
    ] as const
  ).map(([key, name]) => {
    const raw = readFileSync(join(dist, name));
    const body = enc === 'raw' ? raw : Buffer.from((enc === 'gzip' ? gzipSync(raw, { level: 9 }) : raw).toString('base64'), 'latin1');
    const tag = createHash('sha256').update(body).digest('hex').slice(0, 8);
    const [base, ext] = name.split('.');
    const url = enc === 'raw' ? dataAsWasm && ext === 'data' ? `assets/${base}-data-${tag}.wasm` : `assets/${base}-${tag}.${ext}` : `assets/${base}-${ext}-${enc}-${tag}.txt`;
    return { key, body, file: { url, size: body.length, enc } satisfies DemoFile };
  });
}

/** PGlite 自己找檔案的網址用不到（我們自己下載再交給它）；留著會讓 Vite 多打包一份，在 blob: 的 Worker 裡還會出錯 */
export function pgliteUrls(): Plugin {
  return {
    name: 'demo-pglite-urls',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('@electric-sql/pglite')) return null;
      return {
        code: code
          .replace(/new URL\("(?:\.\/)?([\w.-]+)",\s*import\.meta\.url\)/g, 'new URL("http://pglite.invalid/$1")')
          // 存在 Node 檔案或 OPFS 的做法用不到，不要打包進來
          .replace(/import\("\.\/fs\/[\w-]+\.js"\)/g, 'Promise.reject(new Error("unsupported"))'),
        map: null,
      };
    },
  };
}

const FONTS =
  'https://fonts.googleapis.com/css2?family=Archivo:wght@400..900&family=Michroma&family=Noto+Sans+TC:wght@300..900&family=Silkscreen&display=swap';

/** 把 PGlite 的檔案放進輸出；字型改用 Google Fonts（省下一百多個檔案） */
export function demoAssets(files: ReturnType<typeof demoFiles>, localFonts: boolean, publicUrl: string): Plugin {
  return {
    name: 'demo-assets',
    enforce: 'pre',
    transform(code, id) {
      if (publicUrl && /src\/pages\/Screen\.tsx$/.test(id)) {
        // 大螢幕的 QR code：頁面在沙盒裡不知道自己公開的網址，要在建置時給（DEMO_URL）
        const next = code.replace(/new URL\('\.\.\/', `\$\{location\.origin\}\$\{location\.pathname\}`\)\.href/, () => JSON.stringify(publicUrl));
        if (next === code) this.error('Screen.tsx 的 joinUrl 寫法變了，DEMO_URL 沒有套用到');
        return { code: next, map: null };
      }
      if (localFonts || !/src\/styles\.css($|\?)/.test(id)) return null;
      return { code: code.replace(/@import\s+['"][^'"]*brand\/fonts\.css['"];?/, ''), map: null };
    },
    transformIndexHtml(html) {
      // media=print → 下載完才套用：字型慢或連不上時，畫面先用手機內建的字
      const link = `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link rel="stylesheet" href="${FONTS.replace(/&/g, '&amp;')}" media="print" onload="this.media='all'" />`;
      return html.replace('<!--demo-fonts-->', localFonts ? '' : link);
    },
    generateBundle() {
      for (const f of files) this.emitFile({ type: 'asset', fileName: f.file.url, source: f.body });
    },
  };
}

const BAR = 'var(--demo-bar, 0px)';
/**
 * 最上面多了一條示範列，頁面是放在它下面的捲動區裡：
 * 「整個畫面高」要扣掉示範列，貼齊畫面的浮層（position: fixed）也要從示範列下面開始
 */
export function demoBarCss() {
  type Decl = { prop: string; value: string };
  type Rule = { selector: string; walkDecls: (fn: (d: Decl) => void) => void };
  type Root = { source?: { input?: { file?: string } }; walkRules: (fn: (r: Rule) => void) => void };
  return {
    postcssPlugin: 'demo-bar',
    Once(root: Root) {
      if (/src\/demo\//.test(root.source?.input?.file ?? '')) return;
      const fixed = new Set<string>();
      root.walkRules((rule) => {
        rule.walkDecls((d) => {
          if (d.prop === 'position' && d.value === 'fixed') for (const s of rule.selector.split(',')) fixed.add(s.trim());
          if (/\b100[dsl]?vh\b/.test(d.value)) d.value = d.value.replace(/\b100([dsl]?)vh\b/g, `calc(100$1vh - ${BAR})`);
        });
      });
      root.walkRules((rule) => {
        if (!rule.selector.split(',').some((s) => fixed.has(s.trim()))) return;
        rule.walkDecls((d) => {
          if (d.prop === 'inset') {
            const [t, r = t, b = t, l = r] = d.value.split(/\s+(?![^(]*\))/);
            if (t !== 'auto') d.value = `calc(${t === '0' ? '0px' : t} + ${BAR}) ${r} ${b} ${l}`;
          } else if (d.prop === 'top' && d.value !== 'auto') d.value = `calc(${d.value === '0' ? '0px' : d.value} + ${BAR})`;
        });
      });
    },
  };
}
