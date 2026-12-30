// 示範版：npm run build:demo → dist-demo/（一個 index.html，整個資料庫跑在瀏覽器裡）
//   DEMO_URL=https://…     發佈後的網址，大螢幕的 QR code 用；沒有給就不顯示 QR code（沙盒裡不知道自己的網址）
//   DEMO_ASSETS=wasm       資料庫的檔案怎麼放（預設）：壓縮後包成合法的 .wasm。發佈的地方不收 .data，也不會幫忙壓縮
//   DEMO_ASSETS=text       連 .wasm 都不收時：壓縮後存成 .txt（大三分之一）
//   DEMO_ASSETS=raw        原本的 .wasm、.data（只能放在自己的網站）
//   DEMO_FONTS=local       字型放在一起（多一百多個檔案），不用 Google Fonts
//   DEMO_OUT=<資料夾>      換輸出位置
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(process.env.DEMO_OUT ?? join(root, 'dist-demo'));
await build({ configFile: join(root, 'vite.config.ts'), mode: 'demo', logLevel: 'warn', build: { outDir } });

// 發佈的限制：單檔 30 MB、總共 60 MB、250 個檔案；所有網址都要是相對路徑
const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile())
  .map((f) => join(f.parentPath, f.name))
  .map((path) => ({ name: relative(outDir, path), size: statSync(path).size }))
  .sort((a, b) => b.size - a.size);
const total = files.reduce((n, f) => n + f.size, 0);
const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
const problems = [];
if (files.length >= 250) problems.push(`檔案太多：${files.length} 個`);
if (total > 60e6) problems.push(`總共太大：${mb(total)}`);
for (const f of files) if (f.size > 30e6) problems.push(`${f.name} 太大：${mb(f.size)}`);
const html = readFileSync(join(outDir, 'index.html'), 'utf8');
if (/(src|href)="\//.test(html)) problems.push('index.html 裡有絕對路徑');

for (const f of files.slice(0, 8)) console.log(`  ${mb(f.size).padStart(9)}  ${f.name}`);
if (!process.env.DEMO_URL) console.log('  沒有設定 DEMO_URL：大螢幕不顯示掃碼加入');
console.log(`${relative(process.cwd(), outDir) || outDir}：${files.length} 個檔案，共 ${mb(total)}`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
