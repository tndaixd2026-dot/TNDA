import { describe, expect, it } from 'vitest';
import { filmOfFile, filmOfGroup } from '../shared/films.ts';

describe('得獎影片的檔名', () => {
  it('看得出是哪一堂、第幾組', () => {
    for (const [name, key] of [
      ['vsai-1.mp4', 'wed-1'],
      ['kuayu-7.mp4', 'thu-7'],
      ['VSAI_03 final.MP4', 'wed-3'],
      ['基本版-VSAI-第四組-某個作品-無旁白預覽.mp4', 'wed-4'],
      ['樣片v3-跨域第三組-某個作品-LED-3072x1536.mp4', 'thu-3'],
      ['跨域（週四）第10組.webm', 'thu-10'],
      ['ＶＳＡＩ第５組.mp4', 'wed-5'],
    ])
      expect(filmOfFile(name!), name).toBe(key);
  });

  it('看不出來的不猜', () => {
    for (const name of ['第三組.mp4', 'vsai.mp4', 'final-3072x1536.mp4', 'vsai-片頭-2.mp4', 'kuayu-0.mp4']) expect(filmOfFile(name), name).toBeNull();
  });

  it('和網站上的組別對得起來', () => {
    expect(filmOfGroup('wed', '第三組：慢慢郵局')).toBe('wed-3');
    expect(filmOfGroup('thu', '第7組')).toBe('thu-7');
    expect(filmOfGroup('thu', '旁聽')).toBeNull();
  });
});
