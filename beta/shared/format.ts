// 金額與時間的顯示格式。

const WAN = 10_000;

/**
 * 以「萬」為單位的精確數字字串（不含單位），最小單位到 1 元：
 * 350000 → "35"、525000 → "52.5"、123456 → "12.3456"、-120000 → "−12"。
 * 個人報酬可能有 0.5 元（×1.5），也會精確顯示。
 */
export function wan(amount: number): string {
  // 先換成整數「分」（0.01 元）再組字串：報酬最小到 0.05 元（加權 1 位小數 × 倍率 0.5），
  // 用浮點 toFixed 會在 9999.995 元這類邊界進位成「4.」之類的錯字
  const cents = Math.round(Math.abs(amount) * 100);
  const perWan = WAN * 100;
  const whole = Math.floor(cents / perWan);
  const rest = cents % perWan;
  let text = String(whole);
  if (rest > 0) text += '.' + String(rest).padStart(6, '0').replace(/0+$/, '');
  return amount < 0 && cents > 0 ? `−${text}` : text;
}

/** 學生輸入的「萬」金額 → 整數元。小數最多 4 位（= 1 元）；格式不對回傳 null。 */
export function parseWanInput(input: string): number | null {
  let s = input.normalize('NFKC').trim();
  // 有些手機語系的小數點是逗號：「1,5」當成 1.5 萬（金額最多 100 萬，不會有千分位）
  s = /^\d+,\d{1,4}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  const m = /^(\d+)(?:\.(\d{0,4}))?$/.exec(s);
  if (!m) return null;
  const frac = (m[2] ?? '').padEnd(4, '0');
  return Number(m[1]) * WAN + Number(frac);
}

/** 「123,456 元」 */
export function yuanText(amount: number): string {
  return `${amount.toLocaleString('zh-TW')} 元`;
}

/** 帶單位：「35 萬」 */
export function wanText(amount: number): string {
  return `${wan(amount)} 萬`;
}

/** 大字版用的「萬」：1000 萬以上寫到萬，以下最多一位小數。時段加權會有小數，寫完整的話字放不大 */
export function wanShort(amount: number): string {
  const unit = Math.abs(amount) < 1000 * WAN ? WAN / 10 : WAN;
  return wan(Math.round(amount / unit) * unit);
}

export function signedWan(amount: number): string {
  if (amount > 0) return `+${wan(amount)}`;
  return wan(amount);
}

/** 毫秒 → 「04:59」 */
export function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** 台灣時間的「14:05」（不受裝置時區影響） */
export function clockTime(t: number): string {
  const d = new Date(t + 8 * 3600_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}
