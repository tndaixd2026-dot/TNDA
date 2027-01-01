// 把 3D 預演頁的資料夾換到網站後台：
//   BASE=https://….supabase.co API_KEY=<publishable key> ADMIN_PW=<後台密碼> node scripts/upload-page.mjs <資料夾>
// 加 FINAL=1 就換正式版的（scripts/final-names.mjs）。
// 頁面裡有學生姓名，不要複製進這個公開的 repo；登入頁的「現場模擬圖」也是從資料庫拿。也可以在後台「3D 預演」按「換新版」。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { finalNames } from './final-names.mjs';
import { bundlePage, bundlePublic, bundleTv, getCdn, withCdn } from '../shared/bundle.ts';

const dir = process.argv[2];
const { BASE: base, API_KEY: KEY = '', ADMIN_PW } = process.env;
if (!dir || !base || !ADMIN_PW) {
  console.error('需要資料夾、BASE、ADMIN_PW');
  process.exit(2);
}
const files = Object.fromEntries(readdirSync(dir).filter((n) => /\.(js|html)$/.test(n)).map((n) => [n, readFileSync(join(dir, n), 'utf8')]));
const FN = process.env.FINAL === '1' ? finalNames('lab_admin_page_save') : 'lab_admin_page_save';
async function save(page, label, html) {
  const res = await fetch(`${base.replace(/\/$/, '')}/rest/v1/rpc/${FN}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(KEY ? { apikey: KEY, authorization: `Bearer ${KEY}` } : {}) },
    body: JSON.stringify({ pw: ADMIN_PW, page, html }),
  });
  const out = await res.json();
  if (!res.ok || out.error) {
    console.error(`${label}沒有存進去：`, res.status, out.message ?? out);
    process.exit(1);
  }
  console.log(`${label}換好了：${(html.length / 1e6).toFixed(1)} MB，${new Date(out.updatedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}`);
}
const html = bundlePage(files);
const tv = bundleTv(await withCdn(files, getCdn));
await save('rehearsal', '後台的 3D 預演', html);
await save('public', '登入頁的現場模擬圖', bundlePublic(files));
if (tv === null) console.log('這一版沒有電視模式，電視的中場畫面沒有更新');
else await save('tv', '電視的中場畫面', tv);
