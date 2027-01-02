// 瀏覽器端對端測試：用 `npm start` 啟動本機版伺服器（PGlite 跑和 Supabase 相同的 schema.sql；
// `npm run test:e2e` 會先建置本機版），再用 Chromium 打開學生、業師、大螢幕、助教後台，
// 驗證畫面與同步（大螢幕每 1 秒、手機每 2 秒查詢一次）。資料是 supabase/test-seed.sql 的假名單。
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminPlacement } from '../../shared/placement.ts';
import type { AdminPeer } from '../../shared/score.ts';
import { PLAN_STUB } from '../plan-stub.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// 中文管理員密碼（從管理員頁的輸入框打進去）
const ADMIN = '測試老師';
/** 後台帳號：在登入頁登入就進後台 */
const ADMIN_NAME = '後台測試員';
const ADMIN_PIN = '5208';
const DARK_SECONDS = 4;

let server: ChildProcess;
let base = '';
let dataDir = '';
let browser: Browser;
let serverLog = '';

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolvePort(port));
    });
  });
}

async function rpcJson(fn: string, args: Record<string, unknown>) {
  const res = await fetch(`${base}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pw: ADMIN, ...args }),
  });
  return res.json();
}

async function publicState() {
  const res = await fetch(`${base}/rest/v1/rpc/lab_state`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  return res.json();
}

async function admin(fn: string, args: Record<string, unknown>) {
  const res = await fetch(`${base}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pw: ADMIN, ...args }),
  });
  expect(res.status).toBe(200);
  const data = (await res.json()) as { error?: string };
  expect(data.error).toBeUndefined();
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'invest-e2e-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const isWin = process.platform === 'win32';
  server = spawn(isWin ? 'npm.cmd' : 'npm', ['start'], {
    cwd: root,
    shell: isWin,
    detached: !isWin,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      // 正式模式預設不放假名單；這裡的測試要用假名單
      SEED: '1',
      PORT: String(port),
      HOST: '127.0.0.1',
      ADMIN_PASSWORD: ADMIN,
      ADMIN_NAME,
      ADMIN_PIN,
      DATA_DIR: dataDir,
      DARK_SECONDS: String(DARK_SECONDS),
    },
  });
  server.stdout!.on('data', (d: Buffer) => (serverLog += d.toString()));
  server.stderr!.on('data', (d: Buffer) => (serverLog += d.toString()));
  const deadline = Date.now() + 20_000;
  while (!serverLog.includes('已啟動')) {
    if (Date.now() > deadline || server.exitCode !== null) throw new Error(`伺服器沒有啟動：\n${serverLog}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  if (server?.pid) {
    try {
      if (process.platform === 'win32') server.kill();
      else process.kill(-server.pid, 'SIGTERM');
    } catch {
      // 已結束
    }
  }
  await new Promise((r) => setTimeout(r, 300));
  rmSync(dataDir, { recursive: true, force: true });
});

/** 切換測試情境：清掉投資和分數，回到固定的假資料 */
const scene = (name: 'peer' | 'live' | 'dark' | 'break' | 'award') => admin('lab_admin_test_scene', { scene: name });

async function openPage(options: BrowserContextOptions): Promise<Page> {
  const page = await (await browser.newContext(options)).newPage();
  // 找不到按鈕時早點失敗，才看得出是哪一步
  page.setDefaultTimeout(8000);
  return page;
}
const openPhone = () => openPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const openScreen = () => openPage({ viewport: { width: 1920, height: 1080 } });
const openLaptop = () => openPage({ viewport: { width: 1440, height: 780 } });

async function login(page: Page, name: string, password: string) {
  // ?intro=0：跳過進場動畫（進場動畫另外測）
  await page.goto(base + '/?intro=0');
  await page.getByLabel('名牌上的名字').fill(name);
  await page.getByLabel('密碼', { exact: true }).fill(password);
  await page.getByRole('button', { name: '進入', exact: true }).click();
}

/** 頁首的分頁（投資／互評） */
const appTab = (page: Page, label: string) => page.locator('.app-tab', { hasText: label });

/** 假名單的學生密碼都是 0101；登入後切到投資 */
async function loginStudent(page: Page, name: string) {
  await login(page, name, '0101');
  await appTab(page, '投資').click();
  await page.getByText('可用餘額').waitFor();
}

async function loginAdmin(page: Page) {
  await login(page, ADMIN_NAME, ADMIN_PIN);
  await page.locator('.admin-tabs').waitFor();
}

/** 大螢幕排行中某組顯示的金額文字，例如「10萬」 */
function boardTotal(page: Page, group: string) {
  return page.evaluate((g) => {
    for (const row of document.querySelectorAll('.big-row')) {
      if ((row as HTMLElement).dataset.group === g) return row.querySelector('.big-total')?.textContent ?? null;
    }
    return null;
  }, group);
}

describe('npm start 啟動後三個頁面都能開', () => {
  it('伺服器啟動並印出三個頁面的網址', () => {
    expect(serverLog).toContain('已啟動');
    expect(serverLog).toContain('/screen/');
    expect(serverLog).toContain('/admin/');
  });

  it('學生頁：登入表單 → 輸入姓名後看到錢包與各組', async () => {
    await scene('peer'); // 互評開放中、兩場都還沒開盤
    const page = await openPhone();
    const res = await page.goto(base + '/?intro=0');
    expect(res?.status()).toBe(200);
    await expect(page.getByLabel('名牌上的名字').isVisible()).resolves.toBe(true);
    await loginStudent(page, '王小明');
    await expect(page.getByText('VSAI（週三）').first().isVisible()).resolves.toBe(true);
    await expect(page.locator('.stock').count()).resolves.toBe(5);
    await expect(page.locator('.stock-own').innerText()).resolves.toContain('自己的組');
    await page.context().close();
  });

  it('電視：未開盤畫面放規則和上台順序，不放 QR code', async () => {
    const page = await openScreen();
    const res = await page.goto(base + '/screen/?tv');
    expect(res?.status()).toBe(200);
    await page.locator('.pending-kicker', { hasText: /VSAI 開始|等待開盤/ }).waitFor();
    await expect(page.locator('.pending-rules').innerText()).resolves.toContain('帳號和密碼看名牌背面');
    // 上台順序照流程表，不是照組號
    const order = (await publicState()).event.orders.wed.map((id: string) => id.split('：')[0]);
    await expect(page.locator('.lineup-short').allInnerTexts()).resolves.toEqual(order);
    // 網址和 QR code 印在名牌上，畫面不再放
    await expect(page.getByText(/掃碼|QR/).count()).resolves.toBe(0);
    await page.context().close();
  });

  it('管理員頁：登入後進「當天現場」，大按鈕「開盤」要按兩次才執行；五個分頁都能切換', async () => {
    const page = await openLaptop();
    const res = await page.goto(base + '/admin');
    // /admin 會導到 /admin/（和 GitHub Pages 一樣）
    expect(page.url()).toBe(`${base}/admin/`);
    expect(res?.status()).toBe(200);
    // 還沒登入：到統一的登入頁
    await page.getByRole('link', { name: '到登入頁' }).click();
    expect(new URL(page.url()).pathname).toBe('/');
    await loginAdmin(page);
    expect(page.url()).toBe(`${base}/admin/`);
    await page.getByText('等待開盤').waitFor();
    const main = page.locator('.main-action');
    await expect(main.innerText()).resolves.toContain('開盤');
    // 第一下只會變成「再按一次確認」，還沒開盤
    await main.click();
    await expect(main.innerText()).resolves.toContain('再按一次確認');
    expect((await publicState()).courses.wed.phase).toBe('pending');
    // 3 秒內沒再按就自動取消
    await page.waitForTimeout(3300);
    await expect(main.innerText()).resolves.not.toContain('再按一次確認');
    await main.click();
    await main.click();
    await page.getByText('開盤中', { exact: true }).first().waitFor({ timeout: 3000 });
    expect((await publicState()).courses.wed.phase).toBe('open');
    // 主按鈕接著變成第一組上台（照上台順序）
    const first = (await publicState()).event.orders.wed[0].split('：')[0];
    await expect(main.innerText()).resolves.toContain(`${first}上台`);
    // 事前準備：檢查清單；結算輸出：還沒封盤
    await page.getByRole('button', { name: /事前準備/ }).click();
    await page.getByText('準備檢查').waitFor();
    await page.getByRole('button', { name: /業師評分/ }).click();
    await page.locator('.ads-course').first().waitFor();
    await page.getByRole('button', { name: /學生互評/ }).click();
    await page.getByText('王小明').first().waitFor();
    await page.getByRole('button', { name: /結算輸出/ }).click();
    await page.getByText('封盤後才有結果').first().waitFor();
    await admin('lab_admin_reset', { course: 'wed' });
    await page.context().close();
  });
});

describe('登入頁的開場動畫：主視覺的蛋裂開', () => {
  it('第一次開啟會播：先排出蛋，再裂開；播完才能登入；同一分頁不再播', async () => {
    const page = await openPhone();
    await page.goto(base + '/');
    await page.locator('.intro').waitFor();
    await expect(page.locator('.login-inner').getAttribute('inert')).resolves.not.toBeNull();
    await page.locator('.intro-stage-draw').waitFor();
    await page.locator('.intro-stage-hatch').waitFor({ timeout: 8000 });
    // 真的有畫出東西：蛋的白、標題的橘、小雞的黃
    await page.waitForTimeout(1200);
    const colors = await page.locator('canvas.intro-art').evaluate((el) => {
      const c = el as HTMLCanvasElement;
      const { data } = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
      const n = { white: 0, orange: 0, yellow: 0 };
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
        // 字很細，邊緣會比較暗
        if (r > 180 && g > 180 && b > 180) n.white++;
        else if (r > 210 && g > 50 && g < 100 && b < 70) n.orange++;
        else if (r > 120 && g > r * 0.7 && b < 40) n.yellow++;
      }
      return n;
    });
    for (const n of Object.values(colors)) expect(n).toBeGreaterThan(500);
    await page.locator('.intro').waitFor({ state: 'detached', timeout: 4000 });
    await expect(page.locator('.login-inner').getAttribute('inert')).resolves.toBeNull();
    await page.getByLabel('名牌上的名字').fill('王小明');
    await page.reload();
    await expect(page.locator('.intro').count()).resolves.toBe(0);
    await page.context().close();
  });

  it('可以按「跳過」', async () => {
    const page = await openPhone();
    await page.goto(base + '/?intro=1');
    await page.locator('.intro-art').waitFor();
    await page.getByRole('button', { name: /跳過/ }).click();
    await page.locator('.intro').waitFor({ state: 'detached', timeout: 2000 });
    await page.getByLabel('名牌上的名字').waitFor();
    await page.context().close();
  });

  it('播完自己收掉；整段動畫和伺服器回傳的資料都沒有學生姓名、出席', async () => {
    const page = await openPhone();
    const calls: string[] = [];
    page.on('request', (r) => {
      const m = r.url().match(/rpc\/(\w+)/);
      if (m) calls.push(m[1]);
    });
    await page.goto(base + '/?intro=1');
    await page.locator('.intro-stage-hatch').waitFor();
    expect((await page.locator('.intro').innerText()).replace(/\s/g, '')).toBe('>HATCH_SUCCESS_跳過');
    expect(new Set(calls)).toEqual(new Set(['lab_state']));
    await page.locator('.intro').waitFor({ state: 'detached', timeout: 5000 });
    // 登入頁下面有測試帳號（只有測試版才有），所以看不在測試帳號裡的學生
    expect(await page.evaluate(() => document.body.innerText)).not.toContain('李小華');
    await page.context().close();
  });

  it('系統設定「減少動態效果」時不播', async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    await page.goto(base + '/');
    await page.getByLabel('名牌上的名字').waitFor();
    await expect(page.locator('.intro').count()).resolves.toBe(0);
    await ctx.close();
  });
});

describe('登入頁的現場模擬圖', () => {
  it('不用登入就能打開 3D 和 2D，按「回首頁」或上一頁都回到登入頁；還沒放上來時說明', async () => {
    const phone = await openPhone();
    await phone.goto(base + '/?intro=0');
    await phone.getByRole('link', { name: /3D 現場/ }).click();
    await phone.getByText('模擬圖還沒放上來').waitFor();
    // 真的頁面不在 repo 裡：用一個把網址印出來的小網頁代替
    const html = `<!DOCTYPE html><html><head></head><body><p id="at"></p><div class="send"><button>複製給助教</button></div><script>document.getElementById('at').textContent=(location.hash||'3d')+' '+self.origin</script></body></html>`;
    await admin('lab_admin_page_save', { page: 'public', html });
    await phone.reload();
    await phone.frameLocator('.pv-frame').getByText('3d null').waitFor();
    await phone.getByRole('link', { name: '回首頁' }).click();
    await phone.getByLabel('密碼', { exact: true }).waitFor();
    await phone.getByRole('link', { name: /2D 道具圖/ }).click();
    await phone.frameLocator('.pv-frame').getByText('#props null').waitFor();
    // 舊的交件按鈕不能出現：按了不會存
    const send = phone.frameLocator('.pv-frame').locator('.send');
    await expect(send.getByText('複製給助教').isVisible()).resolves.toBe(false);
    await expect(send.evaluate((e) => getComputedStyle(e, '::after').content)).resolves.toContain('這裡只是試擺，不會存');
    await phone.goBack();
    await phone.getByLabel('密碼', { exact: true }).waitFor();
    await admin('lab_admin_page_save', { page: 'public', html: null });
    await phone.context().close();
  });
});

describe('瀏覽器實測：學生下單 → 大螢幕', () => {
  it('學生在手機頁按「＋」後，大螢幕畫面 2 秒內顯示新金額；暗盤隱藏金額；倒數結束自動封盤', async () => {
    await scene('peer');
    await admin('lab_admin_phase', { course: 'wed', action: 'open' });
    const screen = await openScreen();
    await screen.goto(base + '/screen/?tv');
    await screen.getByLabel('目前排行').waitFor();

    // 還沒有人投：不排名次，不會五組都標成第一
    await expect(screen.locator('.big-row').count()).resolves.toBe(5);
    await expect(screen.locator('.big-row.top').count()).resolves.toBe(0);

    const phone = await openPhone();
    await loginStudent(phone, '王小明'); // 週三第1組
    const row = phone.locator('.stock', { hasText: '第2組' });
    const plus = row.getByRole('button', { name: /第2組 增加/ });

    const latencies: number[] = [];
    for (const expected of ['10萬', '20萬', '30萬']) {
      // 先等按鈕停止進場動畫（Playwright 會等元素不再移動才點），從真正按下的那一刻開始計時
      await plus.click({ trial: true });
      const t0 = Date.now();
      await plus.click();
      await screen.waitForFunction(
        (want) => {
          for (const r of document.querySelectorAll('.big-row')) {
            if ((r as HTMLElement).dataset.group === '第2組') return r.querySelector('.big-total')?.textContent === want;
          }
          return false;
        },
        expected,
        { timeout: 2000, polling: 20 },
      );
      latencies.push(Date.now() - t0);
    }
    // 下面那排小人物：登入的人站一個，投資就跳出金額，底色是那一組的顏色，沒有名字
    await expect(screen.locator('.crowd img').count()).resolves.toBe(1);
    await expect.poll(() => screen.locator('.crowd i').textContent(), { timeout: 2000 }).toBe('+10');
    await expect(screen.locator('.crowd span').getAttribute('style')).resolves.toContain('--series-2');
    expect(await screen.evaluate(() => document.documentElement.outerHTML)).not.toContain('王小明');
    console.log(`瀏覽器實測：手機按下「＋」到大螢幕顯示新金額（毫秒）：${latencies.join(', ')}`);
    expect(Math.max(...latencies)).toBeLessThan(2000);
    await expect(boardTotal(screen, '第2組')).resolves.toBe('30萬');
    await expect(screen.locator('.big-row.top').allInnerTexts()).resolves.toEqual([expect.stringContaining('光的翻譯機')]);
    // 大螢幕只寫組名，不寫第幾組
    expect(await screen.locator('.big').innerText()).not.toMatch(/第\s*\d+\s*組/);
    await expect(row.locator('.hold-amount').innerText()).resolves.toContain('30');
    // 餘額數字會滑動到新值，等它停下來
    await expect.poll(() => phone.locator('.wallet-value').innerText(), { timeout: 2000 }).toContain('70');

    // 沒有單組上限：可以 all in 100 萬；超過餘額才擋下並提示，金額不變
    await phone.getByRole('button', { name: '10 萬', exact: true }).click();
    for (let i = 0; i < 7; i++) await plus.click();
    await expect(row.locator('.hold-amount').innerText()).resolves.toContain('100');
    await plus.click();
    await phone.getByText('餘額不足', { exact: true }).waitFor();
    await expect(row.locator('.hold-amount').innerText()).resolves.toContain('100');
    const minus = row.getByRole('button', { name: /第2組 減少/ });
    for (let i = 0; i < 5; i++) await minus.click();
    await expect.poll(() => phone.locator('.wallet-value').innerText(), { timeout: 2000 }).toContain('50');
    await phone.getByRole('button', { name: '5 萬', exact: true }).click();

    // 第3組上台報告：大螢幕與手機都顯示「報告中 ×1.4」，投給第3組的錢加權 ×1.4
    await admin('lab_admin_present', { course: 'wed', grp: '第3組：慢慢郵局' });
    await screen.locator('.big-who').getByText('慢慢郵局').waitFor({ timeout: 2000 });
    await phone.locator('.stock-boost-tag').getByText('現在投', { exact: false }).waitFor({ timeout: 4000 });

    // 進入暗盤：大螢幕只剩倒數，沒有任何金額；學生端隱藏各組金額但看得到自己的
    await admin('lab_admin_phase', { course: 'wed', action: 'dark' });
    await screen.getByText('暗盤中 金額隱藏').waitFor({ timeout: 2000 });
    await expect(screen.locator('.big-total').count()).resolves.toBe(0);
    expect(await screen.evaluate(() => document.body.innerText)).not.toContain('萬');
    await phone.getByText('金額隱藏').first().waitFor({ timeout: 4000 });
    await expect(phone.locator('.quote-total').count()).resolves.toBe(0);
    const third = phone.locator('.stock', { hasText: '第3組' });
    await third.getByRole('button', { name: /第3組 增加/ }).click();
    await expect(third.locator('.hold-amount').innerText()).resolves.toContain('5');
    await expect.poll(() => phone.locator('.wallet-value').innerText(), { timeout: 2000 }).toContain('45');
    await phone.getByText('加權後 7 萬').waitFor({ timeout: 4000 });
    await expect.poll(() => screen.locator('.crowd i').textContent(), { timeout: 2000 }).toBe('？');
    expect(await screen.locator('.crowd span').getAttribute('style')).toBeFalsy();
    await screen.locator('.big-who').waitFor();

    // 倒數結束自動封盤：結果先不公開，大螢幕輪播各組作品，學生手機等待頒獎
    await screen.locator('.waiting-title', { hasText: '中場休息' }).waitFor({ timeout: (DARK_SECONDS + 3) * 1000 });
    expect(await screen.evaluate(() => document.body.innerText)).not.toContain('萬');
    await screen.locator('.carousel .showcase-slogan').waitFor();
    await phone.getByText('中場休息').first().waitFor({ timeout: 4000 });
    await expect(phone.locator('.result-card').count()).resolves.toBe(0);

    // 管理員開始頒獎，一步一步揭曉（也可以用鍵盤／簡報筆的 →）
    const adminPage = await openScreen();
    adminPage.on('dialog', (d) => void d.accept());
    await loginAdmin(adminPage);
    // VSAI 封盤後主按鈕是「切到跨域（週四）」；頒獎從「備用操作」開始，要在確認框按確認
    await adminPage.locator('.main-action', { hasText: '切到跨域' }).waitFor();
    await adminPage.getByText('備用操作').click();
    await adminPage.getByRole('button', { name: '頒獎典禮', exact: true }).click();
    await adminPage.getByRole('button', { name: '開始頒獎', exact: true }).click();
    await screen.getByText('頒獎典禮', { exact: true }).first().waitFor({ timeout: 3000 });
    await adminPage.keyboard.press('ArrowRight');
    await screen.getByText('結果揭曉', { exact: false }).waitFor({ timeout: 3000 });
    const labels: string[] = await rpcJson('lab_admin_overview', {}).then((o) => o.stage.awardLabels);
    const goto = (label: string) => admin('lab_admin_stage', { action: 'goto', step: labels.indexOf(label) });
    // 第 1 名揭曉前，手機還看不到報酬
    await expect(phone.locator('.result-card').count()).resolves.toBe(0);
    // 業師拆信封：大螢幕只有獎項主視覺，沒有得獎組；後台的大按鈕寫著要唸的是哪一組
    await goto('VSAI（週三）：拆信封，一飛沖天獎');
    await screen.getByAltText('頒獎：一飛沖天獎').waitFor({ timeout: 3000 });
    await expect.poll(() => screen.locator('.award-art img').evaluate((i) => (i as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect(screen.evaluate(() => document.body.innerText)).resolves.not.toMatch(/第\d組/);
    const publish = adminPage.locator('.main-action', { hasText: '公布' });
    await publish.waitFor();
    await expect(publish.innerText()).resolves.toMatch(/業師唸完再按：VSAI 第\d組/);
    // 剛走到這一步時手滑多按一下：不會提早公布
    await adminPage.keyboard.press('ArrowRight');
    await adminPage.waitForTimeout(2200);
    expect((await publicState()).stage.scene.kind).toBe('envelope');
    await expect(phone.locator('.result-card').count()).resolves.toBe(0);
    // 按「公布」連按兩下：停在得獎畫面，不會跳到下一個獎
    await adminPage.keyboard.press('ArrowRight');
    await adminPage.waitForTimeout(300);
    await adminPage.keyboard.press('ArrowRight');
    await expect.poll(async () => (await publicState()).stage.scene.kind).toBe('rocket');
    // 沒有影片的組、電視：直接是得獎組的作品畫面
    await screen.locator('.stage-first .showcase-slogan').waitFor({ timeout: 10_000 });
    await screen.locator('.stage-first .member').first().waitFor();
    // 揭曉第 1 名的同時，學生手機出現自己的報酬；名次要等股神獎頒完
    await phone.locator('.result-card').waitFor({ timeout: 5000 });
    await phone.getByText('45 萬沒投完').waitFor();
    await phone.getByText('等股神獎頒完公布').waitFor();
    await expect(phone.locator('.result-rank').count()).resolves.toBe(0);
    expect((await publicState()).stage.scene.kind).toBe('rocket');
    await goto('VSAI（週三）：股神獎');
    await screen.locator('.stage-god').getByText('股神獎', { exact: true }).waitFor({ timeout: 3000 });
    await phone.locator('.result-rank', { hasText: '第 1 名 / 1 人' }).waitFor({ timeout: 9000 });
    await phone.getByText('等股神獎頒完公布').waitFor({ state: 'detached' });

    // 回到盤況畫面：已揭曉，顯示完整排行；排行榜只列各組金額，不列學生姓名
    await adminPage.getByRole('button', { name: '盤況畫面', exact: true }).click();
    await adminPage.getByRole('button', { name: '切回盤況畫面', exact: true }).click();
    await screen.locator('.final-table').waitFor({ timeout: 3000 });
    const table = await screen.locator('.final-table').innerText();
    expect(table).toContain('−45');
    expect(table).not.toContain('王小明');

    // 管理員按「取消封盤」：倒數已結束，所以回到開盤中；大螢幕回到走勢與排行，學生又能下單
    await adminPage.getByRole('button', { name: '取消封盤', exact: true }).click();
    await adminPage.locator('.modal').getByRole('button', { name: '取消封盤', exact: true }).click();
    await screen.getByLabel('目前排行').waitFor({ timeout: 3000 });
    await expect(boardTotal(screen, '第2組')).resolves.toBe('50萬');
    await phone.locator('.btn-plus').first().waitFor({ timeout: 4000 });
    await expect(phone.locator('.btn-plus').first().isEnabled()).resolves.toBe(true);
    await expect(phone.locator('.result-card').count()).resolves.toBe(0);
    await adminPage.context().close();
    await screen.context().close();
    await phone.context().close();
  }, 60_000);
});

describe('瀏覽器實測：業師評分', () => {
  it('手機上按等級、加減、直接打數字都會存；助教看得到；封盤後鎖定', async () => {
    await scene('peer');
    await admin('lab_admin_phase', { course: 'wed', action: 'open' });
    const phone = await openPhone();
    await login(phone, '業師A', '1001');
    await phone.locator('.mx-item', { hasText: '光的翻譯機' }).click();
    await phone.getByRole('heading', { name: /光的翻譯機/ }).waitFor();

    const crit = phone.locator('.mx-crit');
    await expect(crit.count()).resolves.toBe(3);
    const box = (i: number) => crit.nth(i).locator('input');
    await crit.nth(0).locator('.mx-grade').first().click();
    const first = Number(await box(0).inputValue());
    await crit.nth(0).locator('.mx-step-btn').nth(1).click();
    await expect.poll(() => box(0).inputValue()).toBe(String(first + 1));
    await box(1).fill('80');
    await box(1).press('Enter');
    await phone.getByText('還有 1 項沒評').waitFor();
    // 不合格的數字不會存
    await box(2).fill('101');
    await box(2).press('Enter');
    await phone.getByText('分數要是 0 到 100 的整數').waitFor();
    await expect(box(2).inputValue()).resolves.toBe('');
    await box(2).fill('70');
    await box(2).press('Enter');
    await phone.getByText('已儲存').first().waitFor();

    // 重新整理後分數還在
    await phone.reload();
    await phone.locator('.mx-item', { hasText: '光的翻譯機' }).click();
    await expect.poll(async () => Promise.all([0, 1, 2].map((i) => box(i).inputValue()))).toEqual([String(first + 1), '80', '70']);
    const total = await phone.locator('.mx-total').innerText();

    // 助教後台看到同一個加權總分
    const laptop = await openLaptop();
    await loginAdmin(laptop);
    await laptop.getByRole('button', { name: /業師評分/ }).click();
    const row = laptop.locator('.ads-course').first().locator('tr', { hasText: '光的翻譯機' }).first();
    await expect.poll(() => row.innerText()).toContain(total.replace('加權總分', '').trim());

    // 封盤：業師的分數鎖住
    await admin('lab_admin_phase', { course: 'wed', action: 'dark' });
    await phone.locator('.mx-dark-time').waitFor();
    await phone.getByText('已封盤，分數鎖定').waitFor({ timeout: (DARK_SECONDS + 5) * 1000 });
    await expect(box(0).isDisabled()).resolves.toBe(true);
    await laptop.context().close();
    await phone.context().close();
  });
});

describe('瀏覽器實測：學生互評', () => {
  it('後台看得到誰填到哪裡，只列沒填完的人，可以一起延長', async () => {
    await scene('peer');
    const phone = await openPhone();
    await login(phone, '王小明', '0101');
    await appTab(phone, '互評').click();
    await phone.locator('.peer-course', { hasText: '週四' }).click();
    await phone.getByRole('button', { name: '開始填' }).click();
    for (const q of [1, 2, 3]) await phone.locator(`#peer-q${q} .peer-opt`).nth(3).click();
    await phone.getByText('已自動存好').waitFor();
    const still = (await phone.locator('.peer-course.on .peer-course-state').innerText()).trim();

    const laptop = await openLaptop();
    await loginAdmin(laptop);
    await laptop.getByRole('button', { name: /學生互評/ }).click();
    const rows = laptop.locator('.adp-students > li');
    const ming = rows.filter({ has: laptop.locator('.adp-name', { hasText: '王小明' }) });
    // 和學生手機上寫的「還有 N 項」一樣
    await ming.locator('.ads-tag', { hasText: still }).waitFor();
    expect(still).toMatch(/^還有 \d+ 項$/);
    await expect(ming.locator('.adp-left').innerText()).resolves.toMatch(/^還差：.+最後兩題$/);

    const all = await rows.count();
    await laptop.getByLabel('只看沒填完的').check();
    const todo = await rows.count();
    expect(todo).toBeLessThan(all);
    await expect(rows.locator('.ads-tag', { hasText: '已送出' }).count()).resolves.toBe(0);
    await expect(laptop.locator('.adp-bar .ads-text').innerText()).resolves.toContain(`還有 ${todo} 人沒填完`);

    await laptop.getByRole('button', { name: '一起延長' }).click();
    await laptop.getByRole('button', { name: '延長一天' }).click();
    await laptop.getByText(`沒填完的 ${todo} 人可以填到`).waitFor();
    await expect(laptop.locator('.adp-ext').count()).resolves.toBe(todo);
    // 再打開看到的是延長後的時間；選錯了可以取消
    const ext = (await laptop.locator('.adp-ext').first().innerText()).replace('延長到 ', '');
    await laptop.getByRole('button', { name: '一起延長' }).click();
    await laptop.locator('.adp-panel').getByText(`現在可以填到 ${ext}`).waitFor();
    await laptop.getByRole('button', { name: '取消延長' }).click();
    await laptop.locator('.adp-ext').first().waitFor({ state: 'detached' });
    await expect(laptop.locator('.adp-ext').count()).resolves.toBe(0);
    // 勾著「只看沒填完的」時最後一個人也送出了：名單要回來，不能一片空白
    await laptop.route('**/rpc/lab_admin_peer', async (route) => {
      const res = await route.fetch();
      const data = (await res.json()) as AdminPeer;
      for (const s of data.courses.thu) Object.assign(s, { submittedAt: data.now - 1000, progress: { ...s.progress, left: 0, people: [], ends: 0 } });
      await route.fulfill({ response: res, json: data });
    });
    await laptop.getByText('全部送出了').waitFor({ timeout: 15000 });
    await expect(rows.count()).resolves.toBe(all);
    await phone.context().close();
    await laptop.context().close();
  });

  it('填完送出 → 業師看得到平均和印象，看不到是誰寫的', async () => {
    await scene('peer');
    const note = '端對端測試寫的印象';
    const phone = await openPhone();
    await login(phone, '王小明', '0101');
    await appTab(phone, '互評').click();
    await phone.getByRole('heading', { name: '組員互評' }).waitFor();
    await phone.locator('.peer-course', { hasText: '週三' }).click();
    // 假資料可能已經幫這位學生填好：三種狀態都走到「填寫」
    const start = phone.getByRole('button', { name: '開始填' });
    const edit = phone.getByRole('button', { name: '修改', exact: true });
    await phone.locator('.peer-tab').first().or(start).or(edit).first().waitFor();
    if (await start.isVisible()) await start.click();
    else if (await edit.isVisible()) await edit.click();

    const tabs = phone.locator('.peer-tab');
    await tabs.first().waitFor();
    const pages = await tabs.count();
    let mate = '';
    for (let i = 0; i < pages; i++) {
      await tabs.nth(i).click();
      if (i === pages - 1) {
        await phone.locator('#peer-role-in').fill('端對端測試');
        await phone.locator('#peer-thanks-in').fill('謝謝大家');
        break;
      }
      const title = await phone.locator('#peer-title').innerText();
      for (const q of [1, 2, 3]) await phone.locator(`#peer-q${q} .peer-opt`).nth(3).click();
      if (await phone.locator('#peer-note-in').count()) {
        mate ||= title.replace(/^你給|打幾分$/g, '');
        await phone.locator('#peer-note-in').fill(note);
      }
    }
    await phone.getByText('已自動存好').waitFor();
    await phone.locator('.peer-main').click();
    await phone.getByRole('heading', { name: /已送出|兩堂都送出了/ }).waitFor();

    // 業師：同一組的組員互評
    const laptop = await openLaptop();
    await login(laptop, '業師A', '1001');
    await laptop.locator('.mx-item', { hasText: '會呼吸的牆' }).click();
    await laptop.getByRole('tab', { name: /互評/ }).click();
    const member = laptop.locator('.mx-member', { hasText: mate });
    await member.getByText(note).waitFor();
    const reply = await fetch(`${base}/rest/v1/rpc/lab_login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '業師A', password: '1001' }),
    }).then((r) => r.json() as Promise<{ token: string }>);
    const raw = await fetch(`${base}/rest/v1/rpc/lab_judge_group`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: reply.token, course: 'wed', grp: '第1組：會呼吸的牆' }),
    }).then((r) => r.text());
    expect(raw).toContain(note);
    expect(raw).not.toMatch(/"(from|author|by|rater)"/);
    await laptop.context().close();
    await phone.context().close();
  });
});

describe('瀏覽器實測：道具擺位', () => {
  const plan = (page: Page) => page.frameLocator('.plc-frame');
  /** 同一組的另一個人 */
  async function mateOf(name: string, course: string): Promise<string> {
    const { roster } = (await rpcJson('lab_admin_overview', {})) as { roster: { name: string; course: string; group: string }[] };
    const group = roster.find((r) => r.name === name && r.course === course)!.group;
    return roster.find((r) => r.course === course && r.group === group && r.name !== name)!.name;
  }
  async function openPlace(page: Page, name: string, course: string) {
    await login(page, name, '0101');
    await appTab(page, '道具').click();
    const pick = page.locator('.peer-course', { hasText: course });
    if (await page.locator('.peer-courses').or(page.locator('.peer-what')).first().waitFor().then(() => pick.count())) await pick.click();
  }

  it('登入先看到還沒填的道具，兩組都修的人打開就是沒填的那一組；都填好了登入先看到互評', async () => {
    await scene('peer');
    await admin('lab_admin_page_save', { page: 'public', html: PLAN_STUB });
    const { roster } = (await rpcJson('lab_admin_overview', {})) as { roster: { name: string; course: string; group: string }[] };
    const { groups } = (await rpcJson('lab_admin_placement', {})) as AdminPlacement;
    const filled = (name: string) => roster.filter((r) => r.name === name).map((r) => !!groups.find((g) => g.course === r.course && g.group === r.group)!.saved);
    const names = [...new Set(roster.map((r) => r.name))];
    // VSAI 填好了、跨域還沒
    const half = names.find((n) => filled(n).length === 2 && filled(n)[0] && !filled(n)[1])!;
    const done = names.find((n) => filled(n).every(Boolean))!;
    const on = (page: Page) => page.locator('.app-tab[aria-current]').innerText();

    const a = await openPhone();
    await login(a, half, '0101');
    await a.getByRole('button', { name: '開始填' }).waitFor();
    expect(await on(a)).toContain('道具');
    const mine = roster.find((r) => r.name === half && r.course === 'thu')!.group;
    await expect(a.locator('.peer-what').innerText()).resolves.toContain(mine.split('：')[0]);
    // 自己按過分頁就不會再被帶走，重新整理也留著
    await appTab(a, '投資').click();
    await a.reload();
    await a.getByText('可用餘額').waitFor();
    await a.waitForTimeout(800);
    expect(await on(a)).toContain('投資');
    await a.context().close();

    const b = await openPhone();
    await login(b, done, '0101');
    await b.getByRole('heading', { name: '組員互評' }).waitFor();
    expect(await on(b)).toContain('互評');
    await b.context().close();
  });

  it('一個人填好；組員打開會看到是誰填的，問要不要改；同時改的時候選要留哪一份', async () => {
    await scene('peer');
    await admin('lab_admin_page_save', { page: 'public', html: PLAN_STUB });
    const mate = await mateOf('王小明', 'thu');
    const a = await openPhone();
    await openPlace(a, '王小明', '跨域');
    await a.getByRole('heading', { name: '還沒有人填' }).waitFor();
    await a.getByRole('button', { name: '開始填' }).click();
    // 在圖上挑擺法、移動，下面跟著變
    await plan(a).getByRole('button', { name: '擺法2' }).click();
    await plan(a).getByRole('button', { name: '往後移' }).click();
    await a.locator('.plc-foot').getByText('擺法：燈板側').waitFor();
    await a.getByRole('button', { name: '下一步' }).click();
    await a.getByText('離 LED 2.6 公尺').waitFor();
    // 交過的檔案上的名稱先帶進來，可以改
    await a.getByText('這是從你們交過的檔案帶入的').waitFor();
    await expect(a.getByLabel('作品名稱').inputValue()).resolves.toBe('風的收藏室');
    await a.getByLabel('作品名稱').fill('《風的收藏室二號》');
    await a.getByText('這是從你們交過的檔案帶入的').waitFor({ state: 'detached' });
    await a.getByLabel('作品名稱').press('Enter');
    await a.getByLabel('自己帶的道具').fill('摺疊桌 1 張');
    await a.getByRole('button', { name: '儲存' }).click();
    await a.getByRole('heading', { name: '你已經填好了' }).waitFor();

    const b = await openPhone();
    await openPlace(b, mate, '跨域');
    await b.getByRole('heading', { name: '王小明已經填好了' }).waitFor();
    await b.getByText('需要再修改嗎').waitFor();
    await b.locator('.plc-ans').getByText('風的收藏室二號', { exact: true }).waitFor();
    await b.getByText('摺疊桌 1 張').waitFor();
    await b.getByRole('button', { name: '不用，這樣就好' }).click();
    await b.getByText('好，就用這一份').waitFor();
    // 改到一半，王小明又存了一次
    await b.getByRole('button', { name: '修改', exact: true }).click();
    await plan(b).getByText('2-00001').waitFor();
    await plan(b).getByRole('button', { name: '擺法3' }).click();
    await a.getByRole('button', { name: '修改', exact: true }).click();
    await plan(a).getByText('2-00001').waitFor();
    await a.getByRole('button', { name: '下一步' }).click();
    await a.getByLabel('自己帶的道具').fill('摺疊桌 2 張');
    await a.getByRole('button', { name: '儲存' }).click();
    await a.getByRole('heading', { name: '你已經填好了' }).waitFor();
    await b.getByText('王小明存了新的一份').waitFor();
    // 離開看一下再回來：打到一半的還在，也可以不要
    await b.getByRole('button', { name: '回上一頁' }).click();
    await b.getByText('你填到一半的時候，王小明存了這一份').waitFor();
    await b.reload();
    await b.locator('.peer-course', { hasText: '跨域' }).click();
    await b.getByRole('button', { name: '接著改我的' }).click();
    await plan(b).getByText('cross-1 3').waitFor();
    await b.getByRole('button', { name: '下一步' }).click();
    // 自己沒寫名稱、組員寫了：換成自己的道具，名稱留著組員寫的
    await b.getByLabel('作品名稱').fill('');
    await b.getByRole('button', { name: '儲存' }).click();
    await b.getByRole('button', { name: '還沒決定，先存道具' }).click();
    await b.getByRole('heading', { name: '王小明在你填的時候先存了一份' }).waitFor();
    await b.getByText('摺疊桌 2 張').waitFor();
    await expect(b.locator('.plc-version').getByText('風的收藏室二號', { exact: true }).count()).resolves.toBe(2);
    await b.getByRole('button', { name: '換成我的' }).click();
    await b.getByRole('heading', { name: '你已經填好了' }).waitFor();
    await b.locator('.plc-ans').getByText('風的收藏室二號', { exact: true }).waitFor();
    // 王小明那邊跟著變成組員填的，再問一次
    await a.getByRole('heading', { name: `${mate}已經填好了` }).waitFor();
    await a.getByText('需要再修改嗎').waitFor();
    await a.context().close();
    await b.context().close();
  });

  it('沒寫作品名稱會提醒；還沒決定可以先存道具，之後打開直接補名稱', async () => {
    await scene('peer');
    await admin('lab_admin_page_save', { page: 'public', html: PLAN_STUB });
    const page = await openPhone();
    await openPlace(page, '陳美玲', '跨域');
    await page.getByRole('button', { name: '開始填' }).click();
    await plan(page).getByText('cross-3 1').waitFor();
    await page.getByRole('button', { name: '下一步' }).click();
    await page.getByRole('button', { name: '儲存' }).click();
    await page.getByRole('alert').getByText('還沒寫作品名稱').waitFor();
    await expect.poll(() => page.evaluate(() => document.activeElement?.id), { timeout: 2000 }).toBe('plc-work');
    await page.getByRole('button', { name: '還沒決定，先存道具' }).click();
    await page.getByRole('heading', { name: '還沒寫作品名稱' }).waitFor();
    const noName = (await rpcJson('lab_admin_placement', {})) as AdminPlacement;
    expect(noName.groups.find((g) => g.stage === 'cross-3')!.saved).toMatchObject({ work: '', by: '陳美玲' });
    expect(Object.keys(noName.works)).not.toContain('cross-3');
    // 同組的人打開也是先請他補
    await page.getByRole('button', { name: '寫作品名稱', exact: true }).click();
    await page.getByLabel('作品名稱').fill('聽不見的合奏');
    await page.getByRole('button', { name: '儲存' }).click();
    await page.getByRole('heading', { name: '你已經填好了' }).waitFor();
    await page.locator('.plc-ans').getByText('聽不見的合奏').waitFor();
    const named = (await rpcJson('lab_admin_placement', {})) as AdminPlacement;
    expect(named.works['cross-3']).toBe('聽不見的合奏');
    // 道具沒有因為先補名稱而跑掉
    expect(named.groups.find((g) => g.stage === 'cross-3')!.saved!.code).toBe('1');
    await page.context().close();
  });

  it('填到一半離開，內容還在；圖打不開可以用文字寫', async () => {
    await scene('peer');
    await admin('lab_admin_page_save', { page: 'public', html: PLAN_STUB });
    const page = await openPhone();
    await openPlace(page, '王小明', '跨域');
    await page.getByRole('button', { name: '開始填' }).click();
    await plan(page).getByRole('button', { name: '擺法3' }).click();
    await page.getByRole('button', { name: '下一步' }).click();
    await page.getByLabel('補充').fill('需要插座');
    // 改版前留下的草稿沒有作品名稱：一樣先帶入
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith('lab.placement:'))!;
      const d = JSON.parse(localStorage.getItem(key)!) as { form: { work?: string } };
      delete d.form.work;
      localStorage.setItem(key, JSON.stringify(d));
    });
    await page.reload();
    await page.locator('.peer-course', { hasText: '跨域' }).click();
    await page.getByRole('button', { name: '接著填' }).click();
    await plan(page).getByText('cross-1 3').waitFor();
    await page.getByRole('button', { name: '下一步' }).click();
    await expect(page.getByLabel('作品名稱').inputValue()).resolves.toBe('風的收藏室');
    await expect(page.getByLabel('補充').inputValue()).resolves.toBe('需要插座');
    await page.getByRole('button', { name: '回上一頁' }).click();
    await page.context().close();

    // 圖還沒放上來
    await admin('lab_admin_page_save', { page: 'public', html: null });
    const other = await openLaptop();
    await openPlace(other, '王小明', '跨域');
    await other.getByRole('button', { name: '開始填' }).click();
    await other.getByText('擺位圖沒有打開').waitFor();
    await other.getByRole('button', { name: '儲存' }).click();
    await other.getByText('還沒寫道具要放在哪裡').waitFor();
    await other.getByLabel('放在哪裡').fill('電視放台前正中間');
    await other.getByRole('button', { name: '儲存' }).click();
    await other.getByRole('heading', { name: '你已經填好了' }).waitFor();
    await other.getByText('電視放台前正中間').waitFor();
    await other.context().close();

    // 圖放上來以後，組員只補一句話：用文字寫的位置不會被圖蓋掉
    await admin('lab_admin_page_save', { page: 'public', html: PLAN_STUB });
    const mate = await openPhone();
    await openPlace(mate, await mateOf('王小明', 'thu'), '跨域');
    await mate.getByRole('button', { name: '我要修改' }).click();
    await expect(mate.getByLabel('放在哪裡').inputValue()).resolves.toBe('電視放台前正中間');
    await mate.getByRole('button', { name: '改在圖上擺' }).click();
    await plan(mate).getByText('cross-1 1').waitFor();
    await mate.getByRole('button', { name: '用原本寫的' }).click();
    await mate.getByLabel('補充').fill('需要插座');
    await mate.getByRole('button', { name: '儲存' }).click();
    await mate.getByRole('heading', { name: '你已經填好了' }).waitFor();
    await mate.getByText('電視放台前正中間').waitFor();
    await mate.context().close();
  });

  it('改到一半不要了，回到存好的那一份；圖上放了自備道具要寫是什麼', async () => {
    await scene('peer');
    await admin('lab_admin_page_save', { page: 'public', html: PLAN_STUB });
    const page = await openPhone();
    await openPlace(page, '王小明', 'VSAI');
    const saved = await page.locator('.plc-ans').innerText();
    await page.getByRole('button', { name: '我要修改' }).click();
    await plan(page).getByRole('button', { name: '擺法2' }).click();
    await page.locator('.plc-foot').getByText('擺法：燈板側').waitFor();
    await page.getByRole('button', { name: '回上一頁' }).click();
    await page.getByText('你上次改到一半').waitFor();
    // 助教改了組名：草稿還在
    const { roster } = (await rpcJson('lab_admin_overview', {})) as { roster: { name: string; course: string; group: string }[] };
    const old = roster.find((r) => r.name === '王小明' && r.course === 'wed')!.group;
    const renamed = roster.map((x) => (x.course === 'wed' && x.group === old ? { ...x, group: `${old}二號` } : x));
    expect(((await rpcJson('lab_admin_roster', { entries: renamed, apply: true })) as { errors: string[] }).errors).toEqual([]);
    await page.reload();
    await page.locator('.peer-what', { hasText: '二號' }).waitFor();
    await page.getByText('你上次改到一半').waitFor();
    await page.getByRole('button', { name: '不要了，用存好的這一份' }).click();
    await page.getByText('需要再修改嗎').waitFor();
    await expect(page.locator('.plc-ans').innerText()).resolves.toBe(saved);
    // 圖打不開先改用文字，圖回來以後從原本的位置開始，不是第一種擺法
    await page.getByRole('button', { name: '我要修改' }).click();
    await plan(page).getByRole('button', { name: '擺法3' }).click();
    await page.getByRole('button', { name: '回上一頁' }).click();
    await admin('lab_admin_page_save', { page: 'public', html: null });
    await page.reload();
    await page.getByRole('button', { name: '接著改我的' }).click();
    await page.getByText('擺位圖沒有打開').waitFor();
    await page.getByRole('button', { name: '改用文字寫' }).click();
    await page.getByRole('button', { name: '回上一頁' }).click();
    await admin('lab_admin_page_save', { page: 'public', html: PLAN_STUB });
    await page.reload();
    await page.getByRole('button', { name: '接著改我的' }).click();
    await page.getByRole('button', { name: '改在圖上擺' }).click();
    await plan(page).getByText('vsai-1 3').waitFor();
    // 換成圖、動過以後離開：原本寫的文字也還拿得回來
    await plan(page).getByRole('button', { name: '擺法2' }).click();
    await page.getByRole('button', { name: '回上一頁' }).click();
    await page.getByRole('button', { name: '接著改我的' }).click();
    await page.getByRole('button', { name: '用原本寫的' }).click();
    await expect(page.getByLabel('放在哪裡').inputValue()).resolves.toContain('擺法：講台側');
    await page.getByRole('button', { name: '回上一頁' }).click();
    // 換到沒有人填的那一組：放了自備道具就要寫
    await page.locator('.peer-course', { hasText: '跨域' }).click();
    await page.getByRole('button', { name: '開始填' }).click();
    await plan(page).getByRole('button', { name: '加自備道具' }).click();
    await page.getByRole('button', { name: '下一步' }).click();
    await page.getByRole('button', { name: '儲存' }).click();
    await page.getByText('還沒寫自備道具是什麼').waitFor();
    await expect.poll(() => page.evaluate(() => document.activeElement?.id), { timeout: 2000 }).toBe('plc-own');
    await page.getByLabel('自己帶的道具').fill('摺疊桌 1 張');
    await page.getByRole('button', { name: '儲存' }).click();
    await page.getByRole('heading', { name: '你已經填好了' }).waitFor();
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent), { timeout: 2000 }).toBe('你已經填好了');
    await page.context().close();
  });

  it('道具擺位的截止時間：學生看得到，時間到了自動變成只能看；助教按「延長一天」就能再填', async () => {
    await scene('peer');
    await admin('lab_admin_page_save', { page: 'public', html: PLAN_STUB });
    const page = await openPhone();
    await openPlace(page, '王小明', '跨域');
    await page.locator('.plc-due', { hasText: /^\d+\/\d+（.）12:00 截止$/ }).waitFor();
    // 剩下幾秒：沒有人按任何東西，時間到就換成截止的樣子
    await admin('lab_admin_placement_close', { until: Date.now() + 6000 });
    await page.locator('.plc-due.peer-soon', { hasText: '剩 00:0' }).waitFor();
    await page.getByText('已經截止，你們這組還沒填').waitFor();
    await expect(page.getByRole('button', { name: '開始填' }).count()).resolves.toBe(0);

    const desk = await openLaptop();
    await loginAdmin(desk);
    await desk.getByRole('button', { name: /道具擺位/ }).click();
    await desk.getByText(/已在 .+ 截止，學生只能看/).waitFor();
    await expect(desk.getByRole('button', { name: '重新開放' }).count()).resolves.toBe(0);
    await desk.getByRole('button', { name: '改截止時間' }).click();
    await desk.getByLabel('或選日期時間').fill('2020-01-01T12:00');
    await desk.getByRole('button', { name: '改成這個時間' }).click();
    await desk.getByText('要選還沒到的時間').waitFor();
    await desk.getByRole('button', { name: '延長一天' }).click();
    await desk.getByText(/收件中，.+ 截止/).waitFor();
    await page.getByRole('button', { name: '開始填' }).waitFor();
    await desk.context().close();
    await page.context().close();
  });

  it('後台的得獎信封：看得到要放誰，放好按一下；得獎組換了會提醒重放', async () => {
    await scene('award');
    const desk = await openLaptop();
    await loginAdmin(desk);
    const panel = desk.locator('.envp');
    await panel.getByText('VSAI 0 / 3 放好了').waitFor();
    // 平常收起來，得獎組不會一直開在螢幕上
    await expect(panel.locator('.envp-row').first().isVisible()).resolves.toBe(false);
    await panel.locator('summary').click();
    const row = panel.locator('.envp-course').first().locator('.envp-row', { hasText: '天使投資獎' });
    await row.getByText('還沒確認得獎組').waitFor();
    const groups: string[] = (await publicState()).courses.wed.groups.map((g: { id: string }) => g.id);
    await admin('lab_admin_angel', { course: 'wed', groups: [groups[0]] });
    await row.getByText('第1組').waitFor();
    await row.getByRole('button', { name: /放好了/ }).click();
    await panel.getByText('VSAI 1 / 3 放好了').waitFor();
    await admin('lab_admin_angel', { course: 'wed', groups: [groups[2]] });
    await panel.getByText('得獎組換了，要重放').waitFor();
    await row.getByText(/信封裡放的是VSAI 第1組/).waitFor();
    await row.getByRole('button', { name: /換好了/ }).click();
    await panel.getByText('得獎組換了，要重放').waitFor({ state: 'detached' });
    await desk.context().close();
  });

  it('負責放卡片的助理：投資旁邊多一頁得獎信封，封盤後看得到要放誰；沒有負責就沒有這一頁', async () => {
    await scene('live');
    const phone = await openPhone();
    await login(phone, '測試助理', '3001');
    const tab = phone.locator('.app-tab', { hasText: '得獎信封' });
    await tab.click();
    await phone.getByText('還沒封盤，封盤後這裡會出現得獎組').first().waitFor();
    await admin('lab_admin_phase', { course: 'wed', action: 'close' });
    const row = phone.locator('.envp-row', { hasText: '一飛沖天獎' });
    await row.getByText(/^VSAI 第\d組/).waitFor();
    await expect(phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).resolves.toBe(true);
    await row.getByRole('button', { name: /放好了/ }).click();
    await row.getByText('✓ 放好了').waitFor();
    // 多按一下不會把剛放好的取消掉
    await row.getByRole('button', { name: /放好了/ }).click();
    await phone.waitForTimeout(500);
    expect((await rpcJson('lab_admin_overview', {})).courses.wed.envelopes[1].packed).toHaveLength(1);
    // 別人看到名牌背面的密碼，用自己的手機登入：看不到得獎組
    const other = await openPhone();
    await login(other, '測試助理', '3001');
    await other.locator('.app-tab', { hasText: '得獎信封' }).click();
    await other.getByText('已經在另一支手機打開了').waitFor();
    await expect(other.locator('.envp-row').count()).resolves.toBe(0);
    await other.context().close();
    // 助教在後台「名牌帳號」收回
    const desk = await openLaptop();
    await loginAdmin(desk);
    await desk.getByRole('button', { name: /事前準備/ }).click();
    await desk.getByRole('button', { name: '不負責得獎信封：測試助理' }).click();
    await tab.waitFor({ state: 'detached' });
    await phone.getByText('可用餘額').first().waitFor();
    await desk.getByRole('button', { name: '負責得獎信封：測試助理', exact: true }).click();
    await desk.locator('.modal').getByRole('button', { name: '好，負責信封' }).click();
    // 重新打開：要重新登入一次
    await phone.getByLabel('名牌上的名字').waitFor();
    await login(phone, '測試助理', '3001');
    await tab.click();
    await row.getByText('✓ 放好了').waitFor();
    await desk.context().close();
    await phone.context().close();
  });

  it('填到一半助教停止收件、把人換到別組：說清楚，不會存到別組', async () => {
    await scene('peer');
    await admin('lab_admin_page_save', { page: 'public', html: PLAN_STUB });
    const page = await openPhone();
    await openPlace(page, '王小明', '跨域');
    await page.getByRole('button', { name: '開始填' }).click();
    await plan(page).getByText('cross-1 1').waitFor();
    await page.getByRole('button', { name: '下一步' }).click();
    await admin('lab_admin_placement_open', { on_off: false });
    await page.getByText('現在改的存不進去').waitFor();
    await expect(page.getByRole('button', { name: '儲存' }).isDisabled()).resolves.toBe(true);
    await admin('lab_admin_placement_open', { on_off: true });
    await page.getByText('現在改的存不進去').waitFor({ state: 'detached' });

    const { roster } = (await rpcJson('lab_admin_overview', {})) as { roster: { name: string; course: string; group: string }[] };
    const to = roster.find((r) => r.course === 'thu' && r.group.startsWith('第3組'))!.group;
    const r = (await rpcJson('lab_admin_roster', { entries: roster.map((x) => (x.name === '王小明' && x.course === 'thu' ? { ...x, group: to } : x)), apply: true })) as { errors: string[] };
    expect(r.errors).toEqual([]);
    // 自己的組別每 15 秒問一次；恢復連線時馬上問
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.getByText('助教把你換到這一組了').waitFor();
    await page.locator('.peer-what', { hasText: '第3組' }).waitFor();
    await expect.poll(() => page.evaluate(() => document.activeElement?.className), { timeout: 2000 }).toBe('plc-moved');
    // 移出跨域的名單：說不在名單上，不是說換到 VSAI 那一組
    await page.getByRole('button', { name: /開始填|我要修改/ }).click();
    await page.locator('.plc-head').waitFor();
    await rpcJson('lab_admin_roster', { entries: roster.filter((x) => !(x.name === '王小明' && x.course === 'thu')), apply: true });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.getByText('你已經不在跨域（週四）的名單上').waitFor();
    await page.context().close();
    await scene('peer');
  });

  it('助教看得到各組填了什麼，在 3D 圖上看；停止收件以後學生不能改', async () => {
    await scene('peer');
    await admin('lab_admin_page_save', { page: 'rehearsal', html: PLAN_STUB });
    const laptop = await openLaptop();
    await loginAdmin(laptop);
    await laptop.getByRole('button', { name: /道具擺位/ }).click();
    const data = (await rpcJson('lab_admin_placement', {})) as AdminPlacement;
    const first = data.groups.find((g) => g.saved)!;
    const row = laptop.locator('.apl-group', { hasText: first.group.split('：')[1] });
    await row.first().getByText(first.saved!.by).waitFor();
    await row.first().getByText(first.saved!.work || '還沒寫').first().waitFor();
    await laptop.getByText(`其中 ${data.groups.filter((g) => g.saved && !g.saved.work).length} 組還沒寫作品名稱`).waitFor();
    const phone = await openPhone();
    await openPlace(phone, '王小明', 'VSAI');
    await phone.getByRole('button', { name: '我要修改' }).waitFor();
    await laptop.getByRole('button', { name: '停止收件' }).click();
    await laptop.getByText('已經停止收件').first().waitFor();
    await phone.getByText('已經截止').waitFor();
    await expect(phone.getByRole('button', { name: '我要修改' }).count()).resolves.toBe(0);
    await laptop.getByRole('button', { name: '重新開放' }).click();
    await phone.getByRole('button', { name: '我要修改' }).waitFor();
    // 圖上直接打開那一組，帶著各組填好的代碼
    await row.first().getByRole('button', { name: '在圖上看' }).click();
    await laptop.frameLocator('.rh-frame').getByText(`#set-${first.stage}`).waitFor();
    await expect(laptop.frameLocator('.rh-frame').locator('#app').innerText()).resolves.toContain(`"${first.stage}":"${first.saved!.code}"`);
    await expect(laptop.frameLocator('.rh-frame').locator('#app').innerText()).resolves.toContain(JSON.stringify(data.works));
    await admin('lab_admin_page_save', { page: 'rehearsal', html: null });
    await phone.context().close();
    await laptop.context().close();
  });
});

describe('瀏覽器實測：中場休息投到電視', () => {
  // 真的 3D 頁面不在 repo 裡：用一個照著約定回話的小網頁代替
  const page = (say: string) =>
    `<!DOCTYPE html><html><head></head><body><p id="got"></p><script>onmessage=(e)=>{document.getElementById('got').textContent=JSON.stringify(e.data)};parent.postMessage({type:'${say}'},'*')</script></body></html>`;

  it('電視換成 3D 場景加倒數，倒數也傳進場景；LED 牆是主視覺加倒數；後台關掉就回到原本的畫面', async () => {
    await admin('lab_admin_page_save', { page: 'tv', html: page('tv-ready') });
    await scene('break');
    const [tv, led] = [await openScreen(), await openScreen()];
    await Promise.all([tv.goto(base + '/screen/?tv'), led.goto(base + '/screen/?led')]);
    await tv.locator('.tvb.on').waitFor();
    await expect(tv.locator('.tvb-time').innerText()).resolves.toMatch(/^0[789]:\d\d$/);
    await expect(tv.locator('.tvb-text').innerText()).resolves.toMatch(/中場休息\s+\d\d:\d\d 跨域開始/);
    const got = tv.frameLocator('.tvb-scene').locator('#got');
    await expect.poll(() => got.innerText(), { timeout: 3000 }).toContain('"first":"時間販賣機"');
    const before = (JSON.parse(await got.innerText()) as { left: number }).left;
    await expect.poll(async () => (JSON.parse(await got.innerText()) as { left: number }).left, { timeout: 4000 }).toBeLessThan(before);
    // 場景碰不到這個網站的資料
    await expect(tv.frames()[1].evaluate(() => self.origin)).resolves.toBe('null');

    // LED 牆：主視覺加倒數，沒有 3D 場景
    await led.locator('.kv .tvb-text', { hasText: '中場休息' }).waitFor();
    await expect(led.locator('.kv .tvb-time').innerText()).resolves.toMatch(/^0[789]:\d\d$/);
    await expect(led.locator('.tvb').count()).resolves.toBe(0);

    await admin('lab_admin_tv', { on_off: false });
    await tv.locator('.waiting-title', { hasText: '中場休息' }).waitFor();
    await expect(tv.locator('.tvb').count()).resolves.toBe(0);
    await admin('lab_admin_tv', { on_off: true });
    await tv.locator('.tvb.on').waitFor();
    // 跨域開盤：電視換成走勢圖，LED 牆只剩主視覺
    await admin('lab_admin_set_active', { course: 'thu' });
    await tv.locator('.tvb.on').waitFor();
    await admin('lab_admin_phase', { course: 'thu', action: 'open' });
    await tv.getByLabel('目前排行').waitFor();
    await expect(tv.locator('.tvb').count()).resolves.toBe(0);
    await led.locator('.tvb-bar').waitFor({ state: 'detached' });
    await expect(led.locator('.kv-art').isVisible()).resolves.toBe(true);
    await tv.context().close();
    await led.context().close();
  });

  it('3D 開不起來：電視留在原本的中場畫面', async () => {
    await admin('lab_admin_page_save', { page: 'tv', html: page('tv-failed') });
    await scene('break');
    const tv = await openScreen();
    await tv.goto(base + '/screen/?tv');
    await tv.locator('.waiting-title', { hasText: '中場休息' }).waitFor();
    await new Promise((r) => setTimeout(r, 1500));
    await expect(tv.locator('.tvb').count()).resolves.toBe(0);
    await expect(tv.locator('.waiting-title').isVisible()).resolves.toBe(true);
    await admin('lab_admin_page_save', { page: 'tv', html: null });
    await tv.context().close();
  });
});

describe('瀏覽器實測：場控台', () => {
  it('打開 LED 牆和電視兩個視窗，各自選要放什麼；頒獎開始就換回跟著流程', async () => {
    await scene('live');
    const con = await openLaptop();
    await con.goto(base + '/screen/');
    const card = (name: string) => con.locator('.console-card', { hasText: name });
    const [led, tv] = [card('LED 牆'), card('電視')];
    await led.getByText('視窗還沒打開').waitFor();
    await expect(led.locator('.console-now strong').innerText()).resolves.toBe('主視覺');
    await expect(tv.locator('.console-now strong').innerText()).resolves.toBe('投資即時');

    const open = async (c: typeof led) => (await Promise.all([con.waitForEvent('popup'), c.getByRole('button', { name: '打開視窗' }).click()]))[0];
    let ledWin = await open(led);
    const tvWin = await open(tv);
    await ledWin.locator('.kv-art').waitFor();
    // 主視覺真的有畫出來
    await expect.poll(() => ledWin.locator('.kv-art').evaluate((i) => (i as HTMLImageElement).naturalWidth), { timeout: 5000 }).toBeGreaterThan(0);
    await tvWin.getByLabel('目前排行').waitFor();
    await led.getByText('視窗開著').waitFor();
    await tv.getByText('視窗開著').waitFor();

    // 只換 LED 牆，電視不動
    await led.getByText('投資即時', { exact: true }).click();
    await ledWin.getByLabel('目前排行').waitFor();
    await led.getByText('黑畫面', { exact: true }).click();
    await ledWin.locator('.screen-off').waitFor();
    await expect(tvWin.getByLabel('目前排行').isVisible()).resolves.toBe(true);
    // 重新整理後還是同一個；再按一次只叫到前面，不重新載入
    await ledWin.reload();
    await ledWin.locator('.screen-off').waitFor();
    await ledWin.evaluate(() => Object.assign(window, { kept: true }));
    await led.getByRole('button', { name: '把視窗叫到前面' }).click();
    await expect(ledWin.evaluate(() => (window as unknown as { kept?: boolean }).kept)).resolves.toBe(true);
    expect(con.context().pages()).toHaveLength(3);
    // 還沒到中場也可以先放中場畫面
    await led.getByText('中場休息', { exact: true }).click();
    await ledWin.locator('.kv .tvb-text', { hasText: '中場休息' }).waitFor();

    // 固定在黑畫面、視窗剛好關著的時候開始頒獎：重新打開直接是頒獎
    await led.getByText('黑畫面', { exact: true }).click();
    await ledWin.close();
    await led.getByText('視窗還沒打開').waitFor();
    await scene('award');
    await admin('lab_admin_stage', { action: 'awards' });
    ledWin = await open(led);
    await ledWin.locator('.stage-mode-awards').waitFor();
    await tvWin.locator('.stage-mode-awards').waitFor();
    await expect(led.getByRole('radio', { name: '跟著流程' }).isChecked()).resolves.toBe(true);
    // 頒獎時電視也可以固定放投資即時
    await tv.locator('.console-now strong', { hasText: '頒獎' }).waitFor();
    await tv.getByText('投資即時', { exact: true }).click();
    await tvWin.locator('.stage-mode-awards').waitFor({ state: 'detached' });

    // 視窗跑到別的頁面去：再按一次就換回來
    await ledWin.goto(base + '/admin/');
    await led.getByText('視窗還沒打開').waitFor();
    await led.getByRole('button', { name: '打開視窗' }).click();
    await ledWin.locator('.stage-mode-awards').waitFor();
    // 另外開一個場控台：叫不到原本的視窗，但不能再開第二個
    const con2 = await con.context().newPage();
    await con2.goto(base + '/screen/');
    await con2.locator('.console-card', { hasText: 'LED 牆' }).getByRole('button', { name: '把視窗叫到前面' }).click();
    await con2.getByText('LED 牆的視窗已經開著').waitFor();
    await expect.poll(() => con.context().pages().length).toBe(4);
    await con2.close();

    await ledWin.close();
    await led.getByText('視窗還沒打開').waitFor();
    await con.context().close();
  });

  it('開盤前的投資說明：場控台、後台都能直接點第幾頁，聽最後按的；按開盤就收起來', async () => {
    await scene('peer');
    const con = await openLaptop();
    await con.goto(base + '/screen/');
    const ctx = con.context();
    const walls: Page[] = [];
    for (const q of ['?led', '?tv']) {
      const p = await ctx.newPage();
      p.setDefaultTimeout(8000);
      await p.goto(base + '/screen/' + q);
      walls.push(p);
    }
    const both = (sel: string) => Promise.all(walls.map((p) => p.locator(sel).waitFor()));
    const card = con.locator('.console-card', { hasText: '怎麼投' });
    const led = con.locator('.console-card', { hasText: 'LED 牆' }).first();
    await expect(card.getByRole('button', { name: '下一頁 →' }).isDisabled()).resolves.toBe(true);
    await led.getByText('黑畫面', { exact: true }).click();
    await walls[0].locator('.screen-off').waitFor();

    // 場控台：固定在黑畫面也會換過去，兩個螢幕同一頁
    await card.getByRole('button', { name: '怎麼投' }).click();
    await both('.guide-1');
    await led.locator('.console-now strong', { hasText: '投資說明' }).waitFor();
    await card.getByRole('button', { name: '下一頁 →' }).click();
    await both('.guide-2');
    await con.keyboard.press('ArrowRight');
    await both('.guide-3');
    // 示範動畫真的在動，而且不會自己換頁
    for (const p of walls) {
      await p.getByText('示範，人和金額都是假的').waitFor();
      const total = () => p.locator('.big-total').first().innerText();
      await expect.poll(total, { timeout: 6000 }).not.toMatch(/^0/);
    }
    await con.keyboard.press('ArrowRight');
    await both('.guide-3');

    // 後台按的，所有螢幕都跟；場控台也看得到現在第幾頁
    const pc = await openLaptop();
    await loginAdmin(pc);
    await pc.getByRole('button', { name: /當天現場/ }).click();
    const admCard = pc.locator('.guide-card');
    await admCard.getByRole('button', { name: '怎麼算' }).click();
    await both('.guide-2');
    await expect.poll(() => card.getByRole('button', { name: '怎麼算' }).getAttribute('aria-pressed')).toBe('true');
    await pc.locator('.now-kicker', { hasText: '投資說明 · 02 / 03' }).waitFor();
    // 場控台再按：聽場控台的
    await card.getByRole('button', { name: '怎麼投' }).click();
    await both('.guide-1');
    // 收起來：回到平常的畫面
    await card.getByRole('button', { name: '收起來' }).click();
    await walls[0].locator('.kv-art').waitFor();
    await walls[1].locator('.screen-pending').waitFor();
    await card.getByRole('button', { name: '大家一起投' }).click();
    await both('.guide-3');

    // 開盤：說明收起來，電視是真的投資即時
    const open = pc.locator('.main-action');
    await expect(open.innerText()).resolves.toContain('開盤');
    await open.click();
    await open.click();
    await walls[1].locator('.screen-phase-open').waitFor();
    await walls[1].getByLabel('目前排行').waitFor();
    await walls[0].locator('.kv-art').waitFor();
    for (const p of [...walls]) await expect(p.locator('.guide').count()).resolves.toBe(0);
    await card.waitFor({ state: 'detached' });
    await admCard.waitFor({ state: 'detached' });
    await scene('peer');
    await ctx.close();
    await pc.context().close();
  });
});

describe('瀏覽器實測：得獎影片', () => {
  it('場控台先選好影片；業師唸完按公布，LED 牆播得獎組的，播完才是得獎畫面，電視直接看得獎畫面', async () => {
    await scene('award');
    const { courses } = await publicState();
    const winners = [courses.wed.groups[1]!.id, courses.wed.groups[2]!.id];
    await admin('lab_admin_angel', { course: 'wed', groups: winners });
    const con = await openLaptop();
    await con.goto(base + '/screen/');
    const films = con.locator('.console-films');
    await films.getByText('還缺 12 組').waitFor();
    const buffer = readFileSync(join(root, 'tests/e2e/fixtures/film.webm'));
    const file = (name: string, body = buffer) => ({ name, mimeType: 'video/webm', buffer: body });
    await films.locator('input[type=file]').setInputFiles([file('vsai-2.webm'), file('基本版-VSAI-第三組-預覽.webm'), file('kuayu-1.webm'), file('片頭.webm'), file('vsai-4.mp4', Buffer.from('壞掉的檔案'))]);
    await films.getByText('還缺 9 組').waitFor();
    await films.getByText('「片頭.webm」看不出是哪一組').waitFor();
    await films.getByText('「vsai-4.mp4」這個瀏覽器播不出來').waitFor();

    const open = async (name: string) =>
      (await Promise.all([con.waitForEvent('popup'), con.locator('.console-card', { hasText: name }).first().getByRole('button', { name: '打開視窗' }).click()]))[0];
    const led = await open('LED 牆');
    const tv = await open('電視');
    await led.locator('.kv-art').waitFor();
    // 那個視窗還沒點過：先提醒會沒有聲音，點一下就好
    await films.getByText('LED 牆還沒有聲音').waitFor();
    await led.mouse.click(300, 300);
    await films.getByText('LED 牆還沒有聲音').waitFor({ state: 'detached' });
    // 頒獎前可以試播，也可以馬上停
    const video = led.locator('.film video.on');
    await films.getByRole('button', { name: /^試播第2組/ }).click();
    await video.waitFor();
    await films.getByRole('button', { name: '停止試播' }).click();
    await led.locator('.kv-art').waitFor();

    const labels = (await rpcJson('lab_admin_overview', {})).stage.awardLabels as string[];
    const goto = (label: string) => admin('lab_admin_stage', { action: 'goto', step: labels.indexOf(label) });
    await admin('lab_admin_stage', { action: 'awards' });
    await goto('VSAI（週三）：拆信封，TNDA 天使投資獎');
    await led.getByAltText('頒獎：TNDA 天使投資獎').waitFor();
    await tv.getByAltText('頒獎：TNDA 天使投資獎').waitFor();
    await expect(films.getByRole('button', { name: /試播/ }).count()).resolves.toBe(0);
    const drum = () => led.evaluate(() => !document.querySelector('audio')!.paused);
    await con.getByRole('button', { name: '放鼓聲' }).click();
    await con.getByRole('button', { name: '停鼓聲' }).waitFor();
    await expect.poll(drum).toBe(true);

    // 公布：LED 牆馬上是影片（中間不會先閃過得獎畫面），鼓聲停掉；同分的兩組一支接一支，播完才是得獎畫面
    await led.evaluate(() => {
      const w = window as unknown as { order: string[] };
      w.order = [];
      new MutationObserver(() => {
        const now = document.querySelector('.film') ? '影片' : document.querySelector('.stage-first') ? '得獎' : '';
        if (now && w.order.at(-1) !== now) w.order.push(now);
      }).observe(document.body, { subtree: true, childList: true });
    });
    await goto('VSAI（週三）：TNDA 天使投資獎');
    await video.waitFor();
    await tv.locator('.stage-first .showcase-slogan').first().waitFor();
    await expect.poll(drum).toBe(false);
    const first = await video.evaluate((v) => (v as HTMLVideoElement).src);
    await expect.poll(() => video.evaluate((v) => (v as HTMLVideoElement).src).catch(() => first), { timeout: 8000 }).not.toBe(first);
    await led.locator('.stage-first .showcase-slogan').first().waitFor({ timeout: 8000 });
    await expect(led.evaluate(() => (window as unknown as { order: string[] }).order)).resolves.toEqual(['影片', '得獎']);

    // 重新整理不會自己再播；要再看一次、不想播完都可以按
    await led.reload();
    await led.locator('.stage-first').waitFor();
    await expect(led.locator('.film').count()).resolves.toBe(0);
    await con.getByRole('button', { name: '再播一次影片' }).click();
    await video.waitFor();
    await con.getByRole('button', { name: '不播了，看得獎畫面' }).click();
    await led.locator('.stage-first').waitFor();

    // 影片還在播的時候按下一步，要按兩次才會換；換過去又按上一步回來，影片從頭播
    const adminPage = await con.context().newPage();
    await loginAdmin(adminPage);
    await adminPage.getByRole('button', { name: '影片從頭播' }).or(adminPage.getByRole('button', { name: '再播一次影片' })).click();
    await video.waitFor();
    await adminPage.getByText('影片播完再按').waitFor();
    await adminPage.locator('.main-action:enabled', { hasText: '下一步' }).waitFor();
    // 手滑連按兩下不算
    await adminPage.keyboard.press('PageDown');
    await adminPage.keyboard.press('PageDown');
    await adminPage.getByText('影片還在播，再按一次就會換到下一個獎').waitFor();
    await adminPage.waitForTimeout(900);
    expect((await publicState()).stage.scene.kind).toBe('angel');
    await adminPage.keyboard.press('PageDown');
    await led.getByAltText('頒獎：一飛沖天獎').waitFor();
    await goto('VSAI（週三）：TNDA 天使投資獎');
    await video.waitFor();
    // 退回去重新公布、整支播完以後，再退回來就不播了
    await goto('VSAI（週三）：拆信封，TNDA 天使投資獎');
    await led.getByAltText('頒獎：TNDA 天使投資獎').waitFor();
    await goto('VSAI（週三）：TNDA 天使投資獎');
    await video.waitFor();
    await led.locator('.stage-first').waitFor({ timeout: 15_000 });
    await goto('VSAI（週三）：拆信封，一飛沖天獎');
    await led.getByAltText('頒獎：一飛沖天獎').waitFor();
    await goto('VSAI（週三）：TNDA 天使投資獎');
    await led.locator('.stage-first').waitFor();
    await expect(led.locator('.film').count()).resolves.toBe(0);
    // 按完「放鼓聲」，空白鍵一樣是公布
    await goto('VSAI（週三）：拆信封，一飛沖天獎');
    await adminPage.getByRole('button', { name: '放鼓聲' }).click();
    await adminPage.getByRole('button', { name: '停鼓聲' }).waitFor();
    await adminPage.waitForTimeout(2100);
    await adminPage.keyboard.press(' ');
    await led.locator('.stage-first').waitFor();
    await expect.poll(async () => (await publicState()).stage.scene.kind).toBe('rocket');
    await goto('VSAI（週三）：TNDA 天使投資獎');
    await con.getByRole('button', { name: '再播一次影片' }).click();
    await video.waitFor();
    // 多開的 LED 視窗關掉，按鈕還在
    const extra = await con.context().newPage();
    await extra.goto(base + '/screen/?led');
    await extra.locator('.stage-first').waitFor();
    await extra.close({ runBeforeUnload: false });
    await con.waitForTimeout(500);
    await expect(con.getByRole('button', { name: '不播了，看得獎畫面' }).isVisible()).resolves.toBe(true);

    // 場控固定成黑畫面：影片也要停
    await con.getByText('黑畫面', { exact: true }).first().click();
    await led.locator('.screen-off').waitFor();
    await expect(led.locator('.film').count()).resolves.toBe(0);
    await con.getByText('跟著流程', { exact: true }).first().click();
    await led.locator('.stage-first').waitFor();

    // 沒有影片的組、個人獎：直接看結果
    await goto('VSAI（週三）：拆信封，股神獎');
    await led.getByAltText('頒獎：股神獎').waitFor();
    await goto('VSAI（週三）：股神獎');
    await led.locator('.stage-god .god-name').first().waitFor();
    await expect(led.evaluate(() => !document.querySelectorAll('audio')[1]!.paused)).resolves.toBe(true);

    await admin('lab_admin_stage', { action: 'market' });
    await films.getByRole('button', { name: '活動結束後，刪掉這台電腦上的影片' }).click();
    await films.getByRole('button', { name: '確定，全部刪掉' }).click();
    await films.getByText('還缺 12 組').waitFor();
    await con.context().close();
  }, 90_000);
});

describe('瀏覽器實測：後台帳號', () => {
  it('在登入頁登入就進後台；重新整理還在；登出後要重新登入；鎖住時用備用密碼進來解鎖', async () => {
    const page = await openLaptop();
    await page.goto(base + '/screen/');
    await loginAdmin(page);
    expect(page.url()).toBe(`${base}/admin/`);
    await page.reload();
    await page.locator('.admin-tabs').waitFor();
    // 憑證不留在瀏覽器裡：關掉分頁就沒了
    await expect(page.evaluate(() => Object.values(localStorage).some((v) => /^[0-9a-f]{64}$/.test(v)))).resolves.toBe(false);
    const token = await page.evaluate(() => sessionStorage.getItem('lab.admin'));
    await page.getByRole('button', { name: '登出' }).click();
    await page.getByRole('link', { name: '到登入頁' }).waitFor();
    await expect.poll(async () => ((await rpcJson('lab_admin_check', { pw: token })) as { error?: string }).error).toBe('unauthorized');
    // 焦點接到新的標題；按「上一頁」不會回到還填著名字和密碼的登入頁
    await expect(page.evaluate(() => document.activeElement?.tagName)).resolves.toBe('H1');
    await page.goBack();
    expect(page.url()).toBe(`${base}/screen/`);

    for (let i = 0; i < 3; i++) {
      await login(page, ADMIN_NAME, '0000');
      await page.locator('.login-error', { hasText: '密碼不對' }).waitFor();
    }
    await login(page, ADMIN_NAME, ADMIN_PIN);
    await page.locator('.login-error', { hasText: '錯太多次' }).waitFor();
    // 直接打開備用密碼那一格
    await page.getByRole('link', { name: '用備用密碼進後台' }).click();
    await page.getByLabel('備用密碼', { exact: true }).fill(ADMIN);
    await page.getByRole('button', { name: '進後台' }).click();
    await page.getByRole('button', { name: /事前準備/ }).click();
    await page.getByRole('button', { name: `解鎖：${ADMIN_NAME}` }).click();
    await page.getByText(`「${ADMIN_NAME}」可以登入了`).waitFor();
    await loginAdmin(await (await browser.newContext()).newPage());
    await page.context().close();
  });

  it('好幾位學生被鎖住：一個按鈕全部解鎖；匯入名單只貼幾個人時，先說會少了誰', async () => {
    await scene('peer');
    for (const name of ['王小明', '許家豪']) for (let i = 0; i < 5; i++) await rpcJson('lab_login', { pw: undefined, name, password: '9999' });
    const page = await openLaptop();
    await login(page, ADMIN_NAME, ADMIN_PIN);
    await page.getByRole('button', { name: /事前準備/ }).click();
    await page.getByRole('button', { name: '全部解鎖（2 個）' }).click();
    await page.getByText('2 個帳號都解鎖了').waitFor();
    await expect(page.getByRole('button', { name: /全部解鎖/ }).count()).resolves.toBe(0);
    await expect(rpcJson('lab_login', { pw: undefined, name: '王小明', password: '0101' }).then((r) => typeof r.token)).resolves.toBe('string');

    await page.getByLabel('貼上名單').fill('王小明,週三,第2組：光的翻譯機\n許家豪,週三,第1組：會呼吸的牆');
    await page.getByRole('button', { name: '預覽' }).click();
    const warn = page.locator('.roster-warn', { hasText: 'VSAI（週三）的新名單少了' });
    await warn.waitFor();
    await expect(warn.innerText()).resolves.toMatch(/少了 18 人\s+.*黃雅婷/);
    await expect(warn.innerText()).resolves.not.toContain('王小明');
    await page.getByText(/現在 \d+ 人，匯入後 2 人/).waitFor();
    await page.getByRole('button', { name: '確認匯入' }).click();
    await page.getByText(/整堂課的名單會換成這一份，VSAI（週三）少了 \d+ 人，他們會從這堂課拿掉/).waitFor();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.context().close();
  });

  it('一堂課的業師一次改成同一組密碼：那堂課都換了，另一堂不變', async () => {
    const page = await openLaptop();
    await login(page, ADMIN_NAME, ADMIN_PIN);
    await page.getByRole('button', { name: /事前準備/ }).click();
    const form = page.locator('form', { has: page.getByRole('heading', { name: '一堂課用同一組密碼' }) });
    await form.getByLabel('VSAI（週三） 3 位').check();
    await form.getByLabel('新密碼').fill('6172');
    await form.getByRole('button', { name: '全部改成這組' }).click();
    await page.getByText('業師A、業師B、業師C。已經登入的裝置').waitFor();
    await page.getByRole('button', { name: '全部改掉' }).click();
    await page.getByText('VSAI（週三） 3 位業師的密碼改好了').waitFor();
    await expect(form.getByLabel('新密碼').inputValue()).resolves.toBe('');
    const signIn = async (name: string, password: string) => typeof (await rpcJson('lab_login', { pw: undefined, name, password })).token;
    for (const name of ['業師A', '業師B', '業師C']) await expect(signIn(name, '6172')).resolves.toBe('string');
    await expect(signIn('業師A', '1001')).resolves.toBe('undefined');
    await expect(signIn('業師D', '1004')).resolves.toBe('string');
    // 其他測試還要用原本的密碼
    for (const [i, name] of ['業師A', '業師B', '業師C'].entries()) await admin('lab_admin_judge_save', { name, courses: {}, password: String(1001 + i) });
    await page.context().close();
  });

  it('登入過期：在哪一個分頁都會回到登入；這個瀏覽器有學生登入著，也看得到登入頁', async () => {
    const page = await openLaptop();
    await login(page, '王小明', '0101');
    await page.locator('.app-head').waitFor();
    const student = await page.evaluate(() => localStorage.getItem('lab.token'));
    await page.goto(base + '/?login');
    await page.getByLabel('名牌上的名字').fill(ADMIN_NAME);
    await page.getByLabel('密碼', { exact: true }).fill(ADMIN_PIN);
    await page.getByRole('button', { name: '進入', exact: true }).click();
    await page.getByRole('button', { name: /結算輸出/ }).click();
    const download = page.getByRole('button', { name: /下載/ }).first();
    await download.waitFor();
    const token = await page.evaluate(() => sessionStorage.getItem('lab.admin'));
    await rpcJson('lab_logout', { token, pw: undefined });
    await download.click();
    await page.getByText('登入過期了，請重新登入').waitFor();
    await page.getByRole('link', { name: '到登入頁' }).click();
    await page.getByLabel('名牌上的名字').waitFor();
    // 學生原本的登入沒有被動到
    await expect(page.evaluate(() => localStorage.getItem('lab.token'))).resolves.toBe(student);
    await page.goto(base + '/');
    await page.locator('.app-head', { hasText: '王小明' }).waitFor();
    await page.context().close();
  });
});

describe('背景音樂（假的 Spotify）', () => {
  const CLIENT = '0123456789abcdef0123456789abcdef';
  const LIST = 'A1b2C3d4E5f6G7h8I9j0Kl';
  /** 假的官方播放器：分頁裡的 __spotify 看得到現在有沒有在出聲 */
  const SDK_JS = `
    const sp = (window.__spotify = { playing: false, volume: 0, track: 1, connected: false, token: null });
    window.Spotify = { Player: class {
      constructor(o) { this.o = o; this.on = {}; sp.me = this; }
      addListener(e, cb) { this.on[e] = cb; }
      emit(e, x) { this.on[e] && this.on[e](x); }
      state() { return { paused: !sp.playing, context: { uri: sp.uri || null }, track_window: { current_track: { name: '第 ' + sp.track + ' 首歌', uri: 'spotify:track:T1b2C3d4E5f6G7h8I9j0Kl', artists: [{ name: '測試樂團' }], album: { name: '測試專輯', images: [{ url: 'https://i.scdn.co/image/ab67616d00001e02' + sp.track, width: 300, height: 300 }] } } } }; }
      set(p) { sp.playing = p; this.emit('player_state_changed', this.state()); }
      async connect() { this.o.getOAuthToken((t) => { sp.token = t; sp.connected = true; setTimeout(() => this.emit('ready', { device_id: 'dev1' }), 50); }); return true; }
      disconnect() { sp.connected = false; sp.playing = false; }
      async pause() { this.set(false); }
      async resume() { this.set(true); }
      async nextTrack() { sp.track++; this.set(true); }
      async previousTrack() { sp.track--; this.set(true); }
      async setVolume(v) { sp.volume = v; }
      async getCurrentState() { return sp.uri ? this.state() : null; }
      async activateElement() {}
    } };
    window.onSpotifyWebPlaybackSDKReady();`;

  /** 專輯封面：不要真的去 Spotify 拿 */
  const fakeCover = (page: Page) => page.route('https://i.scdn.co/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"/>' }));

  async function fakeSpotify(page: Page) {
    await fakeCover(page);
    const seen = { logins: 0, refreshes: 0, delay: 0 };
    let challenge = '';
    await page.route('https://accounts.spotify.com/authorize?**', async (r) => {
      const q = new URL(r.request().url()).searchParams;
      expect([q.get('client_id'), q.get('redirect_uri'), q.get('code_challenge_method')]).toEqual([CLIENT, `${base}/admin/`, 'S256']);
      challenge = q.get('code_challenge')!;
      seen.logins++;
      await r.fulfill({ status: 302, headers: { location: `${q.get('redirect_uri')}?code=c0de&state=${q.get('state')}` } });
    });
    await page.route('https://accounts.spotify.com/api/token', async (r) => {
      const b = new URLSearchParams(r.request().postData() ?? '');
      const cors = { 'access-control-allow-origin': '*' };
      await new Promise((done) => setTimeout(done, seen.delay));
      if (b.get('grant_type') === 'authorization_code') {
        const ok = b.get('code') === 'c0de' && createHash('sha256').update(b.get('code_verifier')!).digest('base64url') === challenge;
        await r.fulfill({ status: ok ? 200 : 400, headers: cors, json: ok ? { access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3600 } : { error: 'invalid_grant' } });
      } else {
        seen.refreshes++;
        await r.fulfill({ status: 200, headers: cors, json: { access_token: 'at-2', refresh_token: 'rt-2', expires_in: 3600 } });
      }
    });
    await page.route('https://sdk.scdn.co/spotify-player.js', (r) => r.fulfill({ contentType: 'text/javascript', body: SDK_JS }));
    await page.route('https://api.spotify.com/v1/**', async (r) => {
      const req = r.request();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': 'authorization, content-type' };
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      if (!/^Bearer at-/.test(req.headers().authorization ?? '')) return r.fulfill({ status: 401, headers: cors });
      if (req.url().includes('/me/player/play')) {
        expect(req.url()).toContain('device_id=dev1');
        const uri = (req.postDataJSON() as { context_uri: string }).context_uri;
        await page.evaluate((u) => {
          const sp = (window as unknown as { __spotify: { uri: string; me: { set: (p: boolean) => void } } }).__spotify;
          sp.uri = u;
          sp.me.set(true);
        }, uri);
      }
      return r.fulfill({ status: 204, headers: cors });
    });
    return seen;
  }
  const sp = (page: Page) => page.evaluate(() => {
    const { playing, volume, track, uri, connected } = (window as unknown as { __spotify: { playing: boolean; volume: number; track: number; uri?: string; connected: boolean } }).__spotify;
    return { loud: playing && volume > 0, volume, track, uri, connected };
  });

  it('設定、登入 Spotify、從另一台控制；開盤和頒獎就停，重新整理也不會自己播', async () => {
    await scene('break');
    const pc = await openLaptop();
    const seen = await fakeSpotify(pc);
    await loginAdmin(pc);
    const card = pc.locator('.mus');
    await card.getByLabel('Client ID', { exact: true }).fill('亂填');
    await card.getByLabel('播放清單連結').fill(`https://open.spotify.com/playlist/${LIST}?si=x`);
    await card.getByRole('button', { name: '儲存' }).click();
    await pc.getByText('Client ID 是 32 個英文和數字').waitFor();
    await card.getByLabel('Client ID', { exact: true }).fill(CLIENT);
    await card.getByRole('button', { name: '儲存' }).click();
    await card.getByText('先選一台電腦來播').waitFor();
    await card.getByRole('button', { name: '用這台電腦播' }).click();
    await card.getByText('準備好了').waitFor();
    expect(pc.url()).toBe(`${base}/admin/`);
    expect((await sp(pc)).loud).toBe(false);

    // 另一台（手機）按播放，聲音從電腦出來；電腦切到別的分頁也不會斷
    const phone = await openPhone();
    await fakeCover(phone);
    await loginAdmin(phone);
    const remote = phone.locator('.mus');
    await remote.getByText('聲音從另一台電腦出來').waitFor();
    await pc.getByRole('button', { name: /結算輸出/ }).click();
    await remote.getByRole('button', { name: '播放', exact: true }).click();
    await expect.poll(() => sp(pc)).toMatchObject({ loud: true, volume: 0.6, uri: `spotify:playlist:${LIST}` });
    await remote.getByText('第 1 首歌').waitFor();
    await remote.getByRole('button', { name: '下一首' }).click();
    await remote.getByText('第 2 首歌').waitFor();
    await remote.getByRole('button', { name: '上一首' }).click();
    await remote.getByText('第 1 首歌').waitFor();
    await remote.getByLabel('音量').fill('25');
    await expect.poll(async () => (await sp(pc)).volume).toBe(0.25);
    await remote.getByRole('button', { name: '暫停' }).click();
    await expect.poll(async () => (await sp(pc)).loud, { timeout: 5000 }).toBe(false);
    await remote.getByRole('button', { name: '播放', exact: true }).click();
    await expect.poll(async () => (await sp(pc)).loud).toBe(true);

    // 開盤（從第三個地方按）：電腦自己停，手機上也變回「播放」
    await admin('lab_admin_phase', { course: 'thu', action: 'open' });
    await expect.poll(async () => (await sp(pc)).loud, { timeout: 5000 }).toBe(false);
    await remote.getByRole('button', { name: '播放', exact: true }).click();
    // 報告中要放：先問
    await phone.getByRole('dialog').or(phone.getByRole('alertdialog')).getByText('現在是報告中，要放音樂嗎').waitFor();
    await phone.getByRole('button', { name: '放音樂' }).click();
    await expect.poll(async () => (await sp(pc)).loud).toBe(true);
    await admin('lab_admin_stage', { action: 'awards' });
    await expect.poll(async () => (await sp(pc)).loud, { timeout: 5000 }).toBe(false);

    // 重新整理：不用再登入 Spotify，也不會自己播
    await scene('break');
    await pc.getByRole('button', { name: /當天現場/ }).click();
    await card.getByText('中場結束時自己停').waitFor();
    await card.getByRole('button', { name: '播放', exact: true }).click();
    await expect.poll(async () => (await sp(pc)).loud).toBe(true);
    await pc.reload();
    await card.getByText('準備好了').or(card.getByText('再按一次播放')).waitFor();
    await pc.waitForTimeout(2500);
    expect((await sp(pc)).loud).toBe(false);
    await card.getByRole('button', { name: '播放', exact: true }).click();
    await expect.poll(async () => (await sp(pc)).loud).toBe(true);
    expect(seen.logins).toBe(1);

    // Spotify 的登入失效：重新連接（換憑證慢一點）之後，同一台可以繼續播
    await pc.evaluate(() => (window as unknown as { __spotify: { me: { emit: (e: string) => void } } }).__spotify.me.emit('authentication_error'));
    seen.delay = 1500;
    await card.getByRole('button', { name: '重新連接 Spotify' }).click();
    await card.getByText('準備好了').or(card.getByText('再按一次播放')).waitFor();
    expect(seen.logins).toBe(2);
    await card.getByRole('button', { name: '播放', exact: true }).click();
    await expect.poll(async () => (await sp(pc)).loud).toBe(true);

    // 簡報筆：碰過音量之後，頒獎時按 → 還是下一步
    await admin('lab_admin_stage', { action: 'awards' });
    await expect.poll(async () => (await sp(pc)).loud, { timeout: 5000 }).toBe(false);
    await card.getByLabel('音量').click();
    const step = pc.locator('.now-kicker');
    const before = await step.textContent();
    await pc.keyboard.press('ArrowRight');
    await expect.poll(() => step.textContent()).not.toBe(before);
    // 散場：可以再放音樂，LED 牆和電視都有專輯封面和歌名；按暫停就收掉
    await admin('lab_admin_stage', { action: 'end' });
    const walls = [await openScreen(), await openScreen()];
    for (const [i, p] of walls.entries()) {
      await fakeCover(p);
      await p.goto(base + (i ? '/screen/?tv' : '/screen/?led'));
      await p.getByText('謝謝大家').waitFor();
    }
    expect(await walls[0].locator('.song').count()).toBe(0);
    await step.getByText('散場').waitFor();
    await card.getByText('散場時放，放完按暫停').waitFor();
    await card.getByRole('button', { name: '播放', exact: true }).click();
    await expect.poll(async () => (await sp(pc)).loud).toBe(true);
    const track = (await sp(pc)).track;
    for (const p of walls) {
      await p.locator('.song', { hasText: `第 ${track} 首歌` }).waitFor();
      await p.getByRole('img', { name: '專輯封面：測試專輯' }).waitFor();
    }
    await card.getByRole('button', { name: '暫停' }).click();
    for (const p of walls) {
      await p.locator('.song').waitFor({ state: 'detached', timeout: 15_000 });
      await p.context().close();
    }
    await scene('break');

    // 登出後台：馬上停；Spotify 的憑證沒有送到我們的伺服器
    await pc.getByRole('button', { name: '登出', exact: true }).click();
    await expect.poll(() => sp(pc)).toMatchObject({ loud: false, connected: false });
    const row = JSON.stringify(await rpcJson('lab_admin_music', { patch: null }));
    expect(row).not.toMatch(/at-\d|rt-\d|c0de/);
    await pc.context().close();
    await phone.context().close();
  }, 90_000);
});
