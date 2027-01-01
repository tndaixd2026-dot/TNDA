import { describe, expect, it } from 'vitest';
import { cardLines } from '../shared/envelope.ts';

describe('得獎卡片上的字', () => {
  it('課程、第幾組、組名；股神獎是課程、第幾組、人名', () => {
    expect(cardLines('thu', { award: 'rocket', winners: ['第一組：風的形狀', '第2組'] })).toEqual(['跨域 第一組 風的形狀', '跨域 第2組']);
    expect(cardLines('wed', { award: 'stockgod', winners: ['王小明', '李小華'], from: ['第三組：慢慢郵局', '第1組'] })).toEqual(['VSAI 第三組 王小明', 'VSAI 第1組 李小華']);
    // 已經放進去的只記得名字
    expect(cardLines('wed', { award: 'stockgod', winners: ['王小明'] })).toEqual(['VSAI 王小明']);
    expect(cardLines('wed', { award: 'angel', winners: [] })).toEqual([]);
  });
});
