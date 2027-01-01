// LED 牆和電視各自要放什麼（場控台和各視窗共用的規則）
import { describe, expect, it } from 'vitest';
import { contentOf, packShow, readShow, SCREENS, SHOWS } from '../shared/screens.ts';

describe('跟著流程', () => {
  it('平常 LED 牆放主視覺、電視放投資即時', () => {
    expect(contentOf('led', 'auto', 'market', false)).toBe('kv');
    expect(contentOf('tv', 'auto', 'market', false)).toBe('market');
  });
  it('投資說明、中場、頒獎、總結、散場兩邊都會換；頒獎比中場優先', () => {
    for (const id of SCREENS) {
      expect(contentOf(id, 'auto', 'guide', false)).toBe('guide');
      expect(contentOf(id, 'auto', 'guide', true)).toBe('guide');
      expect(contentOf(id, 'auto', 'market', true)).toBe('break');
      expect(contentOf(id, 'auto', 'awards', false)).toBe('awards');
      expect(contentOf(id, 'auto', 'awards', true)).toBe('awards');
      expect(contentOf(id, 'auto', 'summary', false)).toBe('summary');
      expect(contentOf(id, 'auto', 'end', false)).toBe('end');
    }
  });
});

it('場控選了就固定放那一個', () => {
  for (const id of SCREENS) for (const s of SHOWS.filter((x) => x !== 'auto')) for (const stage of ['market', 'awards', 'end'] as const) expect(contentOf(id, s, stage, true)).toBe(s);
});

describe('場控選的記在這台電腦上', () => {
  it('同一天、同一段流程：讀回來還是同一個', () => {
    for (const s of SHOWS) for (const stage of ['market', 'awards', 'summary', 'end'] as const) expect(readShow(packShow(s, stage, 'D1'), stage, 'D1')).toBe(s);
    // 還沒連上時先照選的放；頒獎時選的，切回盤況還在
    expect(readShow(packShow('off', 'market', 'D1'), null, 'D1')).toBe('off');
    expect(readShow(packShow('market', 'awards', 'D1'), 'market', 'D1')).toBe('market');
  });
  it('開始投資說明、開始頒獎、從頒獎進到總結、散場、換了一天：換回跟著流程', () => {
    expect(readShow(packShow('kv', 'market', 'D1'), 'guide', 'D1')).toBe('auto');
    expect(readShow(packShow('off', 'market', 'D1'), 'awards', 'D1')).toBe('auto');
    expect(readShow(packShow('kv', 'market', 'D1'), 'summary', 'D1')).toBe('auto');
    expect(readShow(packShow('market', 'awards', 'D1'), 'summary', 'D1')).toBe('auto');
    expect(readShow(packShow('market', 'summary', 'D1'), 'end', 'D1')).toBe('auto');
    expect(readShow(packShow('off', 'market', 'D1'), 'market', 'D2')).toBe('auto');
    expect(readShow(packShow('off', 'market', 'D1'), null, 'D2')).toBe('auto');
  });
  it('讀到看不懂的內容，當作沒選', () => {
    for (const v of [null, '', 'kv', 'xx|market|D1', '||']) expect(readShow(v, 'market', 'D1')).toBe('auto');
  });
});
