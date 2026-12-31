import { describe, expect, it } from 'vitest';
import { bundlePage } from '../shared/bundle.ts';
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
});
