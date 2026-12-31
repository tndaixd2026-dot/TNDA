// 互評用的線條圖示（2px、方頭），純裝飾：意思都另外用文字寫出來
const PATHS = {
  check: 'M4 12 L10 18 L20 6',
  person: 'M12 4 A4 4 0 1 0 12 12 A4 4 0 1 0 12 4 M4 21 V19 L7 16 H17 L20 19 V21',
  people: 'M9 4 A4 4 0 1 0 9 12 A4 4 0 1 0 9 4 M2 21 V19 L5 16 H13 L16 19 V21 M16 4 A4 4 0 0 1 16 12 M18 16 L22 19 V21',
  talk: 'M3 4 H21 V17 H11 L6 21 V17 H3 Z M8 9 H16 M8 13 H13',
  pencil: 'M4 20 V16 L16 4 L20 8 L8 20 Z M13 7 L17 11',
  arrow: 'M4 12 H20 M14 6 L20 12 L14 18',
  eye: 'M2 12 L7 6 H17 L22 12 L17 18 H7 Z M12 9 A3 3 0 1 0 12 15 A3 3 0 1 0 12 9',
  eyeOff: 'M2 12 L7 6 H17 L22 12 L17 18 H7 Z M4 21 L20 3',
  noName: 'M4 4 H20 V20 H4 Z M8 9 H16 M8 13 H11 M14 16 L18 12',
  save: 'M4 4 H17 L20 7 V20 H4 Z M8 4 V9 H15 V4 M8 20 V14 H16 V20',
  clock: 'M12 3 A9 9 0 1 0 12 21 A9 9 0 1 0 12 3 M12 7 V12 L16 14',
  offline: 'M3 9 Q12 2 21 9 M7 13 Q12 9 17 13 M12 18 V18.5 M4 21 L20 3',
  down: 'M5 9 L12 16 L19 9',
} as const;
export type PeerIconName = keyof typeof PATHS;

export function PeerIcon({ name, size = 24, width = 2 }: { name: PeerIconName; size?: number; width?: number }) {
  return (
    <svg class="peer-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={width} stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
