// 現場兩種畫面（LED 牆、電視）各自要放什麼。場控台（/screen/）和各視窗共用同一份規則。

export const SCREENS = ['led', 'tv'] as const;
export type ScreenId = (typeof SCREENS)[number];
export const SCREEN_NAME: Record<ScreenId, string> = { led: 'LED 牆', tv: '電視' };

/** 場控可以選的：auto 跟著流程，其他是固定放那一個 */
export const SHOWS = ['auto', 'kv', 'market', 'break', 'off'] as const;
export type Show = (typeof SHOWS)[number];
export const SHOW_NAME: Record<Show, string> = { auto: '跟著流程', kv: '主視覺', market: '投資即時', break: '中場休息', off: '黑畫面' };

/** 實際放出來的畫面。stage：頒獎、業師總結（後台一步一步按） */
export type Content = Exclude<Show, 'auto'> | 'awards' | 'summary';
export const CONTENT_NAME: Record<Content, string> = { ...SHOW_NAME, awards: '頒獎', summary: '業師總結' };

/** 跟著流程：頒獎、總結和中場兩邊都會換；其他時候 LED 牆放主視覺、電視放投資即時 */
export function contentOf(id: ScreenId, show: Show, stage: 'market' | 'awards' | 'summary', resting: boolean): Content {
  if (show !== 'auto') return show;
  if (stage !== 'market') return stage;
  if (resting) return 'break';
  return id === 'led' ? 'kv' : 'market';
}
