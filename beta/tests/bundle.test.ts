import { describe, expect, it } from 'vitest';
import { bundlePage, bundlePublic, bundleTv, withCdn } from '../shared/bundle.ts';
import { call, db, PW, useInvestServer, type Err } from './kit.ts';

const FILES = {
  'index.html': `<!DOCTYPE html><html><head><title>預演</title></head><body><script src="data.js"></script><script>for (const f of ['late.js']) load(f)</script></body></html>`,
  'data.js': `const A = '</script><b>$&$1</b>'; /* <!-- */`,
  'late.js': `window.late = '</script>';`,
};

describe('把資料夾包成一個網頁', () => {
  it('直接寫的 js 換成內容、之後才載入的放進表裡；內容裡的 </script> 和 $ 不會弄壞網頁', () => {
    const html = bundlePage(FILES);
    expect(html).not.toContain('src="data.js"');
    expect(html).toContain(`const A = '<\\/script><b>$&$1</b>';`);
    expect(html).toContain('"late.js"');
    // 結尾標籤的數量＝自己放進去的表＋原本兩段
    expect(html.match(/<\/script>/g)).toHaveLength(3);
    expect(html.indexOf('"late.js"')).toBeLessThan(html.indexOf('<title>'));
  });

  it('少選了檔案會說少哪幾個；沒有 index.html 也會說；已經是單一檔案就原樣', () => {
    expect(() => bundlePage({ 'index.html': FILES['index.html'] })).toThrow('少了 data.js、late.js');
    expect(() => bundlePage({ 'data.js': 'x' })).toThrow('找不到 index.html');
    expect(bundlePage({ '預演.html': '<html><head></head></html>' })).toBe('<html><head></head></html>');
  });
});

describe('電視用的 3D 場景', () => {
  const DATA = `const STUDENTS = [
  ['陳小明', 'vsai-1'], ['陳小', 'vsai-4', 'cross-5'],
];
const VSAI_SEATS = 2, JUDGES = ['王業師', '張業師', '', ''];
const GUEST = '李業師';                    // 不坐評審桌
const SEATING = [
  [['', '陳小明', '陳小']],
];
const STAFF = [['主持人', '林助理'], ['搬道具', '黃助理']];`;
  const TV = {
    'index.html': `<!DOCTYPE html><html><head><title>預演</title></head><body><script src="data.js"></script><script>load('decks.js')</script></body></html>`,
    'data.js': DATA,
    'decks.js': `const DECKS = '各組簡報';`,
    'stage.js': `// 陳小明也不能留在註解裡
if (window.TV) parent.postMessage({ type: 'tv-ready' }, '*');`,
  };

  it('真名全部換成代號（座位表對得上）、不含簡報、一打開就是電視模式', () => {
    const html = bundleTv(TV)!;
    for (const name of ['陳小', '王業師', '張業師', '李業師', '林助理', '黃助理', '各組簡報']) expect(html).not.toContain(name);
    expect(html).toContain(`[['', '學生1', '學生2']]`);
    expect(html).toContain(`['主持人', '工作人員6']`);
    expect(html.indexOf('window.TV=true')).toBeLessThan(html.indexOf('data.js') === -1 ? Infinity : html.indexOf('const STUDENTS'));
    expect(html).toContain(`const GUEST = '業師5';`);
    // 後台看的那一份不受影響
    expect(bundlePage(TV)).toContain('陳小明');
    // 不坐評審桌的業師可以沒有，也可以有好幾位；讀不出來就不要上電視
    const guest = (line: string) => bundleTv({ ...TV, 'data.js': DATA.replace(/const GUEST.*/, line) })!;
    expect(guest('')).toContain('工作人員5');
    expect(guest(`const GUEST = ['李業師', '周業師'];`)).not.toMatch(/李業師|周業師/);
    expect(() => guest('const GUEST = `李業師`;')).toThrow('GUEST');
  });

  it('登入頁的那一份：有名字、沒有簡報，不是電視模式', () => {
    const html = bundlePublic(TV);
    expect(html).toContain('陳小明');
    expect(html).not.toContain('各組簡報');
    expect(html).not.toContain('window.TV=true');
    expect(bundlePublic(FILES)).toBe(bundlePage(FILES));
  });

  it('CDN 上的 three.js 一起包進去；抓不到就照原本的方式載入', async () => {
    const url = 'https://cdn.jsdelivr.net/npm/three@0.147.0/build/three.min.js';
    const files = { ...TV, 'index.html': TV['index.html'].replace("load('decks.js')", `load('${url}')`) };
    const html = bundleTv(await withCdn(files, () => Promise.resolve('window.THREE = 1')))!;
    expect(html).toContain(`"${url}":"window.THREE = 1"`);
    expect(await withCdn(files, () => Promise.reject(new Error('斷線')))).toEqual(files);
  });

  it('頁面還沒有電視模式就不做；名單格式變了讀不出來就停下來，不會把名字放上去', () => {
    expect(bundleTv(FILES)).toBeNull();
    expect(() => bundleTv({ ...TV, 'data.js': DATA.replace('STUDENTS', 'PEOPLE') })).toThrow('找不到 STUDENTS');
    expect(() => bundleTv({ ...TV, 'data.js': DATA.replace(/\['陳[^\]]*\],?/g, '') })).toThrow('讀不到學生名單');
  });
});

describe('後台的 3D 預演頁', () => {
  useInvestServer();
  type Page = { updatedAt: number | null; html: string | null } & Err;
  const save = (html: string | null, page = 'rehearsal') => call<Page>('lab_admin_page_save', { pw: PW, page, html });
  const load = (known?: number | null) => call<Page>('lab_admin_page', { pw: PW, page: 'rehearsal', ...(known === undefined ? {} : { known }) });

  it('存進去就拿得到；沒有新版時不重傳內容；換新版、拿掉都可以；要後台密碼', async () => {
    await save(null);
    expect(await load()).toEqual({ updatedAt: null, html: null });
    const html = bundlePage(FILES);
    const a = await save(html);
    expect(await load(null)).toEqual({ updatedAt: a.updatedAt, html });
    expect(await load(a.updatedAt)).toEqual({ updatedAt: a.updatedAt, html: null });
    const b = await save(`${html}<!-- 新版 -->`);
    expect(b.updatedAt).toBeGreaterThan(a.updatedAt!);
    expect((await load(a.updatedAt)).html).toContain('新版');
    expect((await save('不是網頁')).error).toBe('bad_page');
    expect((await save('<html>', '別的頁')).error).toBe('bad_page');
    expect((await save(`<html>${'x'.repeat(8_000_001)}`)).error).toBe('too_big');
    expect((await call<Err>('lab_admin_page', { pw: 'x', page: 'rehearsal' })).error).toBe('unauthorized');
    expect((await call<Err>('lab_admin_page_save', { pw: 'x', page: 'rehearsal', html: null })).error).toBe('unauthorized');
    expect((await db.pg.query('select 1 from lab.site_page')).rows).toHaveLength(1);
    await save(null);
    expect((await load()).html).toBeNull();
  });

  it('登入頁的模擬圖不用登入就拿得到，而且只拿得到那一份', async () => {
    const preview = (known?: number | null) => call<Page>('lab_preview_page', known === undefined ? {} : { known });
    await save('<html>後台，有簡報</html>');
    expect(await preview()).toEqual({ updatedAt: null, html: null });
    const a = await save('<html>模擬圖</html>', 'public');
    expect(await preview()).toEqual({ updatedAt: a.updatedAt, html: '<html>模擬圖</html>', picks: {}, works: {} });
    expect(await preview(a.updatedAt)).toEqual({ updatedAt: a.updatedAt, html: null, picks: {}, works: {} });
    await save(null, 'public');
    expect(await preview()).toEqual({ updatedAt: null, html: null });
    await save(null);
  });

  it('電視版不用登入就拿得到；後台可以關掉；公開狀態會說有沒有新版', async () => {
    type State = { event: { tvPage: number | null; tvScene: boolean }; version: number };
    const state = () => call<State>('lab_state');
    const tv = (known?: number | null) => call<Page>('lab_tv_page', known === undefined ? {} : { known });
    expect((await state()).event).toMatchObject({ tvPage: null, tvScene: true });
    expect(await tv()).toEqual({ updatedAt: null, html: null });
    // 後台那一份有名字，不能從公開的函式拿到
    await save('<html>有名字</html>');
    expect(await tv()).toEqual({ updatedAt: null, html: null });

    const a = await save('<html>電視</html>', 'tv');
    expect((await state()).event.tvPage).toBe(a.updatedAt);
    expect(await tv()).toEqual({ updatedAt: a.updatedAt, html: '<html>電視</html>', picks: {}, works: {} });
    expect(await tv(a.updatedAt)).toEqual({ updatedAt: a.updatedAt, html: null, picks: {}, works: {} });

    expect((await call<Err>('lab_admin_tv', { pw: 'x', on_off: false })).error).toBe('unauthorized');
    await call('lab_admin_tv', { pw: PW, on_off: false });
    expect((await state()).event).toMatchObject({ tvPage: null, tvScene: false });
    expect(await tv()).toEqual({ updatedAt: null, html: null });
    await call('lab_admin_tv', { pw: PW, on_off: true });
    expect((await state()).event.tvPage).toBe(a.updatedAt);
    await save(null, 'tv');
    await save(null);
  });
});
