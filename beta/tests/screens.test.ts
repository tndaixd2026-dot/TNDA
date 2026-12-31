// LED 牆和電視各自要放什麼（場控台和各視窗共用的規則）
import { describe, expect, it } from 'vitest';
import { contentOf, SCREENS, SHOWS } from '../shared/screens.ts';

describe('跟著流程', () => {
  it('平常 LED 牆放主視覺、電視放投資即時', () => {
    expect(contentOf('led', 'auto', 'market', false)).toBe('kv');
    expect(contentOf('tv', 'auto', 'market', false)).toBe('market');
  });
  it('中場、頒獎、總結兩邊都會換；頒獎比中場優先', () => {
    for (const id of SCREENS) {
      expect(contentOf(id, 'auto', 'market', true)).toBe('break');
      expect(contentOf(id, 'auto', 'awards', false)).toBe('awards');
      expect(contentOf(id, 'auto', 'awards', true)).toBe('awards');
      expect(contentOf(id, 'auto', 'summary', false)).toBe('summary');
    }
  });
});

it('場控選了就固定放那一個', () => {
  for (const id of SCREENS) for (const s of SHOWS.filter((x) => x !== 'auto')) for (const stage of ['market', 'awards'] as const) expect(contentOf(id, s, stage, true)).toBe(s);
});
