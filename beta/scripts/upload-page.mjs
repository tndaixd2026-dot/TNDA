// 把 3D 預演頁的資料夾換到網站後台：
//   BASE=https://….supabase.co API_KEY=<publishable key> ADMIN_PW=<後台密碼> node scripts/upload-page.mjs <資料夾>
// 頁面裡有學生姓名，不要複製進這個公開的 repo；網站只有登入後台才看得到。也可以在後台「3D 預演」按「換新版」。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundlePage } from '../shared/bundle.ts';

const dir = process.argv[2];
const { BASE: base, API_KEY: KEY = '', ADMIN_PW } = process.env;
if (!dir || !base || !ADMIN_PW) {
  console.error('需要資料夾、BASE、ADMIN_PW');
  process.exit(2);
}
const files = Object.fromEntries(readdirSync(dir).filter((n) => /\.(js|html)$/.test(n)).map((n) => [n, readFileSync(join(dir, n), 'utf8')]));
const html = bundlePage(files);
const res = await fetch(`${base.replace(/\/$/, '')}/rest/v1/rpc/lab_admin_page_save`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(KEY ? { apikey: KEY, authorization: `Bearer ${KEY}` } : {}) },
  body: JSON.stringify({ pw: ADMIN_PW, page: 'rehearsal', html }),
});
const out = await res.json();
if (!res.ok || out.error) {
  console.error('沒有存進去：', res.status, out.message ?? out);
  process.exit(1);
}
console.log(`換好了：${Object.keys(files).length} 個檔案，${(html.length / 1e6).toFixed(1)} MB，${new Date(out.updatedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}`);
