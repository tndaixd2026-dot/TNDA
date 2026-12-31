// 評分頁的圖示：24×24、線條 2px、方角（路徑照草圖）
const PATHS = {
  clock: 'M12 3 A9 9 0 1 0 12 21 A9 9 0 1 0 12 3 M12 7 V12 L16 14',
  check: 'M4 12 L10 18 L20 6',
  mic: 'M9 3 H15 V13 H9 Z M5 11 V16 H19 V11 M12 16 V21',
  person: 'M12 4 A4 4 0 1 0 12 12 A4 4 0 1 0 12 4 M4 21 V19 L7 16 H17 L20 19 V21',
  team: 'M9 4 A4 4 0 1 0 9 12 A4 4 0 1 0 9 4 M2 21 V19 L5 16 H13 L16 19 V21 M16 4 A4 4 0 0 1 16 12 M18 16 L22 19 V21',
  deck: 'M3 4 H21 V16 H3 Z M12 16 V21 M8 21 H16 M10 8 L14 10 L10 12 Z',
  paper: 'M5 3 H19 V21 H5 Z M9 8 H15 M9 12 H15 M9 16 H13',
  talk: 'M3 4 H21 V17 H11 L6 21 V17 H3 Z M8 9 H16 M8 13 H13',
  arrow: 'M4 12 H20 M14 6 L20 12 L14 18',
  out: 'M14 4 H20 V10 M20 4 L11 13 M9 5 H4 V20 H19 V15',
  lock: 'M5 11 H19 V21 H5 Z M8 11 V7 A4 4 0 0 1 16 7 V11',
  unlock: 'M5 11 H19 V21 H5 Z M8 11 V7 A4 4 0 0 1 15.5 5.2',
  sync: 'M20 12 A8 8 0 1 1 17 5.8 M17.5 2 V6.5 H13',
  alert: 'M12 3 L22 20 H2 Z M12 9 V14 M12 16.5 V17.5',
  close: 'M5 5 L19 19 M19 5 L5 19',
  creative: 'M9 18 H15 M10 21 H14 M9 18 V15 A6 6 0 1 1 15 15 V18',
  visual: 'M2 12 L7 6 H17 L22 12 L17 18 H7 Z M12 9 A3 3 0 1 0 12 15 A3 3 0 1 0 12 9',
  experience: 'M8 12 V5 H11 V11 V3 H14 V11 V5 H17 V12 V9 H20 V16 L17 21 H10 L4 14 L6 12 L8 14',
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 24, stroke = 2, class: cls }: { name: IconName; size?: number; stroke?: number; class?: string }) {
  return (
    <svg
      class={`mx-icon${cls ? ` ${cls}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={stroke}
      stroke-linecap="square"
      stroke-linejoin="miter"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** 差幾項沒評：三格，評過的塗黑 */
export function PartIcon({ done, size = 20 }: { done: number; size?: number }) {
  return (
    <svg class="mx-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <rect key={i} x={2 + i * 7.5} y={6} width={5} height={12} fill={i < done ? 'currentColor' : 'none'} />
      ))}
    </svg>
  );
}
