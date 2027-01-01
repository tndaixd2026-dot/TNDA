import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig, type ViteUserConfig } from 'vitest/config';
import { finalNames } from './scripts/final-names.mjs';
import { demoAssets, demoBarCss, demoFiles, pgliteUrls } from './src/demo/vite-plugin.ts';

// 測試版（npm run build）：連 deploy.config.json 裡的 Supabase，放到 GitHub Pages。
// 正式活動用的（npm run build:final，mode = final）：同一份程式，資料表和函式的名字換成另一套（scripts/final-names.mjs），輸出到 dist-final/。
// 本機版（npm run build:local，mode = standalone）：連同一台主機的 server/main.ts（開發、測試、現場備援）。
// 示範版（npm run build:demo，mode = demo）：整個資料庫跑在瀏覽器裡，不連任何伺服器，輸出到 dist-demo/（見 src/demo/）。
// 環境變數 VITE_SUPABASE_URL／VITE_SUPABASE_ANON_KEY 可以覆蓋 deploy.config.json。
export default defineConfig(({ mode }) => {
  if (mode === 'demo') return demoConfig();
  const local = mode === 'standalone' || mode === 'development';
  const deploy = JSON.parse(readFileSync(resolve(__dirname, 'deploy.config.json'), 'utf8')) as {
    supabaseUrl: string;
    supabaseAnonKey: string;
  };
  const url = local ? '' : (process.env.VITE_SUPABASE_URL ?? deploy.supabaseUrl);
  const key = local ? '' : (process.env.VITE_SUPABASE_ANON_KEY ?? deploy.supabaseAnonKey);
  return {
    base: './',
    plugins: mode === 'final' ? [renameForFinal()] : [],
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(url),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(key),
    },
    build: {
      outDir: mode === 'final' ? 'dist-final' : 'dist',
      // 舊一點的手機也能跑：iOS Safari 14、Android Chrome 87（含 LINE 等 App 內建瀏覽器）
      target: ['es2020', 'safari14', 'chrome87', 'firefox78', 'edge88'],
      sourcemap: false,
      rollupOptions: {
        input: {
          student: resolve(__dirname, 'index.html'),
          screen: resolve(__dirname, 'screen/index.html'),
          admin: resolve(__dirname, 'admin/index.html'),
        },
      },
    },
    server: {
      host: true,
      proxy: {
        '/rest': { target: 'http://localhost:8787' },
      },
    },
    test: {
      include: ['tests/**/*.test.ts', 'src/demo/**/*.test.ts'],
      // 瀏覽器端對端測試另外用 `npm run test:e2e` 執行
      exclude: ['tests/e2e/**', 'node_modules/**'],
      environment: 'node',
      testTimeout: 20_000,
      hookTimeout: 30_000,
    },
  };
});

/** 正式活動用的：自己寫的程式和樣式裡的 lab 換成 expo */
function renameForFinal(): Plugin {
  const own = [resolve(__dirname, 'src'), resolve(__dirname, 'shared')].map((d) => d.replaceAll('\\', '/') + '/');
  return {
    name: 'final-names',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0]!;
      if (!/\.(ts|tsx|css)$/.test(file) || !own.some((d) => file.startsWith(d))) return null;
      return { code: finalNames(code), map: null };
    },
  };
}

/** 示範版。環境變數見 scripts/build-demo.mjs */
function demoConfig(): ViteUserConfig {
  const enc = process.env.DEMO_ASSETS ?? 'wasm';
  if (enc !== 'wasm' && enc !== 'raw' && enc !== 'text') throw new Error('DEMO_ASSETS 只能是 wasm、raw、text');
  const localFonts = process.env.DEMO_FONTS === 'local';
  const publicUrl = process.env.DEMO_URL ?? '';
  const files = demoFiles(__dirname, enc);
  const target = ['es2020', 'safari14', 'chrome87', 'firefox78', 'edge88'];
  // PGlite 裡有 Node 才會走到的程式和用不到的 eval：建置時不用一直提醒
  const onwarn: NonNullable<NonNullable<ViteUserConfig['build']>['rollupOptions']>['onwarn'] = (w, warn) => {
    if (w.code !== 'EVAL' && !/externalized for browser/.test(w.message)) warn(w);
  };
  return {
    root: resolve(__dirname, 'demo'),
    publicDir: resolve(__dirname, 'public'),
    base: './',
    plugins: [pgliteUrls(), demoAssets(files, localFonts)],
    define: {
      'import.meta.env.VITE_SUPABASE_URL': '""',
      'import.meta.env.VITE_SUPABASE_ANON_KEY': '""',
      __DEMO_URL__: JSON.stringify(publicUrl),
      __DEMO_FILES__: JSON.stringify(Object.fromEntries(files.map((f) => [f.key, f.file]))),
    },
    css: { postcss: { plugins: [demoBarCss()] } },
    worker: {
      format: 'iife',
      plugins: () => [pgliteUrls()],
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
    build: { outDir: resolve(__dirname, 'dist-demo'), emptyOutDir: true, target, sourcemap: false, chunkSizeWarningLimit: 2000, rollupOptions: { onwarn } },
  };
}
