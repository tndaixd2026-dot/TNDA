// 示範版（vite --mode demo）建置用的 Vite 外掛，由 vite.config.ts 載入。正式版不會用到。
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';
import type { DemoFile } from './assets.ts';

type Enc = DemoFile['enc'];

/** 把任意內容包成合法的 .wasm：空的模組＋一個自訂區段，內容放在區段裡（取出見 assets.ts 的 unboxWasm） */
export function wasmBox(body: Buffer): Buffer {
  const name = Buffer.from('demo');
  const len: number[] = [];
  for (let n = 1 + name.length + body.length; ; n >>>= 7) {
    len.push(n > 127 ? (n & 127) | 128 : n);
    if (n <= 127) break;
  }
  return Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0, ...len, name.length]), name, body]);
}

/** 讀出 PGlite 的三個檔案，依 enc 轉好格式；檔名帶內容雜湊，下載過就不用再下載 */
export function demoFiles(root: string, enc: Enc) {
  const dist = join(root, 'node_modules/@electric-sql/pglite/dist');
  return (
    [
      ['wasm', 'pglite.wasm'],
      ['data', 'pglite.data'],
      ['initdb', 'initdb.wasm'],
    ] as const
  ).map(([key, name]) => {
    const raw = readFileSync(join(dist, name));
    const small = enc === 'raw' ? raw : gzipSync(raw, { level: 9 });
    const body = enc === 'raw' ? raw : enc === 'text' ? Buffer.from(small.toString('base64'), 'latin1') : wasmBox(small);
    const tag = createHash('sha256').update(body).digest('hex').slice(0, 8);
    const [base, ext] = name.split('.');
    const url = enc === 'raw' ? `assets/${base}-${tag}.${ext}` : `assets/${base}-${ext}-${tag}.${enc === 'text' ? 'txt' : 'wasm'}`;
    return { key, body, file: { url, size: body.length, raw: raw.length, enc } satisfies DemoFile };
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
export function demoAssets(files: ReturnType<typeof demoFiles>, localFonts: boolean): Plugin {
  return {
    name: 'demo-assets',
    enforce: 'pre',
    transform(code, id) {
      if (/src\/pages\/AdminPrep\.tsx$/.test(id)) {
        // 下載改走平台的功能，真的存好才回報（見 shims.ts 的 saveBlob）
        const next = code.replace(/(export async function downloadBlob\((\w+): Blob, (\w+): string\)[^{]*\{)/, (_, head, blob, name) => `${head}\n  if (blob) return saveBlob(${blob}, ${name});`);
        if (next === code) this.error('AdminPrep.tsx 的 downloadBlob 寫法變了，示範版的下載沒有接上');
        return { code: `import { saveBlob } from '../demo/shims.ts';\n${next}`, map: null };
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
