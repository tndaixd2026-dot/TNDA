// 「現在台上」：哪一組在台上、在哪個時段、這個時段還剩多久、現在投給它的加權。
// 大螢幕是 BigLive.tsx，手機（Student.tsx）用 StageClock。
import { countdown } from '../../shared/format.ts';
import { PRESENT_STAGES, PRESENT_WINDOW_MS, stageAt, type StageNow } from '../../shared/rules.ts';
import type { PublicCourse } from '../../shared/types.ts';

export interface PresentingNow extends StageNow {
  group: string;
  elapsedMs: number;
}

/** 目前在報告的組與時段；沒有組在報告（或已封盤）回傳 null */
export function presentingNow(pc: PublicCourse, now: number): PresentingNow | null {
  if (!pc.presenting || pc.phase === 'closed') return null;
  const elapsedMs = Math.max(0, now - pc.presenting.startedAt);
  return { group: pc.presenting.group, elapsedMs, ...stageAt(elapsedMs) };
}

/** 某組現在投下去的加權（只有報告中的組在時段內才大於 1） */
export function weightNow(p: PresentingNow | null, group: string): number {
  return p && p.group === group ? p.weight : 1;
}

/** 下一個要上台的組：照上台順序，第一個還沒上過台的 */
export function nextGroup(pc: PublicCourse, order: readonly string[]): string | null {
  return order.find((g) => !pc.presented[g] && g !== pc.presenting?.group) ?? null;
}

/** 三個時段各走了多少（0～1） */
function stageFills(elapsedMs: number): number[] {
  let start = 0;
  return PRESENT_STAGES.map((st) => {
    const fill = Math.min(1, Math.max(0, (elapsedMs - start) / st.ms));
    start += st.ms;
    return fill;
  });
}

/** 手機：現在是簡報／演示／講評、剩多久（大字），下面是三個時段的進度 */
export function StageClock({ p }: { p: PresentingNow }) {
  const at = p.stage ? PRESENT_STAGES.indexOf(p.stage) : PRESENT_STAGES.length;
  const fills = stageFills(p.elapsedMs);
  return (
    <>
      <p class="mk-big">
        <strong>{p.stage ? p.stage.label : '講評結束'}</strong>
        {p.stage && (
          <span>
            <small>剩</small>
            <span class="mk-clock">{countdown(p.leftMs)}</span>
          </span>
        )}
      </p>
      <ol class="mk-track" aria-hidden="true">
        {PRESENT_STAGES.map((st, i) => (
          <li key={st.key} class={i === at ? 'on' : undefined} style={{ flexGrow: st.ms / PRESENT_WINDOW_MS }}>
            <i>
              <i style={{ width: `${fills[i] * 100}%` }} />
            </i>
            {st.label}
          </li>
        ))}
      </ol>
    </>
  );
}
