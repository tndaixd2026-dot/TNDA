// 現場兩種畫面（LED 牆、電視）各自要放什麼。場控台（/screen/）和各視窗共用同一份規則。

export const SCREENS = ['led', 'tv'] as const;
export type ScreenId = (typeof SCREENS)[number];
export const SCREEN_NAME: Record<ScreenId, string> = { led: 'LED 牆', tv: '電視' };

/** 場控可以選的：auto 跟著流程，其他是固定放那一個 */
export const SHOWS = ['auto', 'kv', 'market', 'break', 'off'] as const;
export type Show = (typeof SHOWS)[number];
export const SHOW_NAME: Record<Show, string> = { auto: '跟著流程', kv: '主視覺', market: '投資即時', break: '中場休息', off: '黑畫面' };

/** 實際放出來的畫面。stage：投資說明（一頁一頁選）、頒獎、業師總結（後台一步一步按）、散場 */
export type Content = Exclude<Show, 'auto'> | 'guide' | 'awards' | 'summary' | 'end';
export const CONTENT_NAME: Record<Content, string> = { ...SHOW_NAME, guide: '投資說明', awards: '頒獎', summary: '業師總結', end: '散場' };

export type StageMode = 'market' | 'guide' | 'awards' | 'summary' | 'end';

/** 場控選的存起來：選了什麼、那時候後台在哪一段、哪一天選的 */
export function packShow(show: Show, stage: StageMode, day: string): string | null {
  return show === 'auto' ? null : [show, stage, day].join('|');
}

/**
 * 讀回來：開始投資說明、頒獎、總結、散場時換回「跟著流程」，前幾天選的也不算，不然視窗晚一點才打開時，頒獎會出不來。
 * stage 是現在的階段，還沒連上時是 null
 */
export function readShow(saved: string | null, stage: StageMode | null, day: string): Show {
  const [name, at, on] = (saved ?? '').split('|');
  if (on !== day || (stage !== null && stage !== 'market' && stage !== at)) return 'auto';
  return SHOWS.find((s) => s === name) ?? 'auto';
}

/** 跟著流程：投資說明、頒獎、總結、散場和中場兩邊都會換；其他時候 LED 牆放主視覺、電視放投資即時 */
export function contentOf(id: ScreenId, show: Show, stage: StageMode, resting: boolean): Content {
  if (show !== 'auto') return show;
  if (stage !== 'market') return stage;
  if (resting) return 'break';
  return id === 'led' ? 'kv' : 'market';
}
