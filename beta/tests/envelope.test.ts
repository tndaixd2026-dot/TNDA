import { describe, expect, it } from 'vitest';
import { breakName, cardLines, nameSize, wide } from '../shared/envelope.ts';

describe('得獎卡片上的字', () => {
  it('課程、第幾組、組名；股神獎是課程、第幾組、人名', () => {
    expect(cardLines('thu', { award: 'rocket', winners: ['第一組：風的形狀', '第2組'] })).toEqual(['跨域 第一組 風的形狀', '跨域 第2組']);
    expect(cardLines('wed', { award: 'stockgod', winners: ['王小明', '李小華'], from: ['第三組：慢慢郵局', '第1組'] })).toEqual(['VSAI 第三組 王小明', 'VSAI 第1組 李小華']);
    // 已經放進去的只記得名字
    expect(cardLines('wed', { award: 'stockgod', winners: ['王小明'] })).toEqual(['VSAI 王小明']);
    expect(cardLines('wed', { award: 'angel', winners: [] })).toEqual([]);
  });

  it('短的名字一行；長的在詞的中間斷成兩行，字比較大', () => {
    for (const name of ['組', '風的形狀', '會呼吸的牆', 'terminal-9']) expect(breakName(`「${name}」`, 180, 76)).toBe(`「${name}」`);
    expect(breakName('「三千六百萬Pixel」', 180, 76)).toBe('「三千六百萬\nPixel」');
    expect(breakName('「早上七點出發的公車」', 180, 76)).toBe('「早上七點\n出發的公車」');
    expect(breakName('「月亮出來就知道要睡了」', 180, 76)).toBe('「月亮出來\n就知道要睡了」');
    expect(breakName('A very long English name', 180, 76)).toBe('A very long\nEnglish name');
  });

  it('字級放得進卡片', () => {
    for (const name of ['「組」', '「會呼吸的牆」', '「早上七點出發的公車」', '「一個非常非常非常非常非常長的組名還沒有結束」', 'W'.repeat(40)]) {
      for (const h of [53, 76]) {
        const text = breakName(name, 180, h);
        const size = nameSize(text, 180, h);
        if (size > 9) {
          expect(text.split('\n').length * size * 1.1).toBeLessThanOrEqual(h);
          expect(Math.max(...text.split('\n').map(wide)) * size).toBeLessThanOrEqual(180);
        }
      }
    }
  });
});
