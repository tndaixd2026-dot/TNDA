// 本機版伺服器進入點：`npm run build:local && npm start`。
// 正式活動用 Supabase + GitHub Pages；這個版本用於開發、測試與現場備援（筆電＋手機熱點）。
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { openDb, type RpcDb } from './db.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const production = env.NODE_ENV === 'production';

let adminPassword = env.ADMIN_PASSWORD ?? '';
if (!adminPassword) {
  if (production) {
    console.error('❌ 正式環境必須設定環境變數 ADMIN_PASSWORD（管理員密碼）');
    process.exit(1);
  }
  adminPassword = 'admin';
  console.warn('⚠️ 未設定 ADMIN_PASSWORD，開發模式使用預設密碼「admin」');
}

// 後台帳號（在登入頁登入就進後台）：ADMIN_NAME 和 ADMIN_PIN 都有設才建立
const adminAccount: [string, string] | undefined = env.ADMIN_NAME && env.ADMIN_PIN ? [env.ADMIN_NAME, env.ADMIN_PIN] : undefined;

const port = Number(env.PORT ?? 8787);
const host = env.HOST ?? '0.0.0.0';
const dataDir = resolve(env.DATA_DIR ?? join(root, 'data'));
const darkSeconds = env.DARK_SECONDS ? Number(env.DARK_SECONDS) : undefined;
if (darkSeconds !== undefined && (!Number.isFinite(darkSeconds) || darkSeconds <= 0)) {
  console.error('❌ DARK_SECONDS 必須是正數（秒）');
  process.exit(1);
}

// 假名單只在開發／彩排時放：正式環境（NODE_ENV=production）預設不放，免得假帳號（密碼 1234、測試業師）
// 混進真正的活動；真的要放就設 SEED=1。SEED=0 則開發時也不放
const seed = env.SEED ? env.SEED === '1' : !production;
// 測試版的假資料（supabase/test-seed.sql）：SCENE=peer／live／dark／award，預設 live
const scene = seed ? (env.SCENE ?? 'live') : undefined;
const darkMs = darkSeconds ? darkSeconds * 1000 : undefined;

let db: RpcDb;
let place = dataDir;
if (env.DATABASE_URL) {
  // 真正的 Postgres（壓力測試、上線前驗證）。平常用不到，要用時才載入 pg 套件
  const { openPg } = await import('./pg.ts');
  db = await openPg({
    url: env.DATABASE_URL,
    adminPassword,
    adminAccount,
    darkMs,
    scene,
    poolSize: env.PG_POOL ? Number(env.PG_POOL) : undefined,
    onError: (fn, err) => console.error(`[${err.code ?? '?'}] ${fn}：${err.message}`),
  });
  place = `Postgres ${new URL(env.DATABASE_URL).host}`;
} else {
  db = await openDb({ dataDir: join(dataDir, 'pgdata'), adminPassword, adminAccount, darkMs, scene });
}
const server = createApp(db, { staticDir: resolve(env.STATIC_DIR ?? join(root, 'dist')) });

server.listen(port, host, () => {
  console.log(`\n期末提報 PitchMarket（本機版）已啟動${darkSeconds ? `（暗盤 ${darkSeconds} 秒）` : ''}，資料存在 ${place}`);
  const urls = [`http://localhost:${port}`];
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) urls.push(`http://${ni.address}:${port}`);
    }
  }
  for (const u of urls) console.log(`  學生端 ${u}/    場控台 ${u}/screen/    管理員 ${u}/admin/`);
});

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`\n收到 ${signal}，關閉中`);
  server.closeAllConnections();
  server.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
