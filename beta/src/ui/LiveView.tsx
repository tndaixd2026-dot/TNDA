// 開盤中的大螢幕：左邊走勢圖、右邊排行。投資即時和投資說明的示範動畫共用。
import { useRef } from 'preact/hooks';
import { wan } from '../../shared/format.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import { multiplierForRank } from '../../shared/rules.ts';
import type { HistoryPoint, PublicCourse } from '../../shared/types.ts';
import { Chart } from './Chart.tsx';
import { Eyebrow, groupIndexMap, pad2, Swatch } from './common.tsx';
import { useFlip } from './motion.ts';
import { PresentingBar, presentingNow } from './Presenting.tsx';
import { Wan, WinBar } from './y2k.tsx';

/** 某時間點各組的金額（取該時間之前最後一個點） */
function totalsAt(points: HistoryPoint[], t: number): Record<string, number> | null {
  let found: HistoryPoint | null = null;
  for (const p of points) {
    if (p.t <= t) found = p;
    else break;
  }
  return found?.totals ?? null;
}

/** sim：投資說明的示範動畫，時鐘照 now 走（比真的快很多） */
export function LiveView({ pc, points, now, offset = 0, sim = false }: { pc: PublicCourse; points: HistoryPoint[]; now: number; offset?: number; sim?: boolean }) {
  const idx = groupIndexMap(pc);
  const boardRef = useRef<HTMLOListElement>(null);
  useFlip(boardRef);
  const ids = pc.groups.map((g) => g.id);
  const before = totalsAt(points, now - 60_000) ?? points[0]?.totals ?? {};
  const live = presentingNow(pc, now);
  const ranked = [...pc.groups].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || (idx.get(a.id) ?? 0) - (idx.get(b.id) ?? 0));
  return (
    <main class="screen-live">
      <section class="screen-chart-panel">
        <WinBar title="MARKET_CHART.EXE" />
        <PresentingBar pc={pc} now={now} size="screen" />
        <Chart groups={ids} points={points} now={now} offset={offset} live sim={sim} label="各組獲得金額的即時走勢" />
      </section>
      <aside class="screen-board">
        <WinBar title="RANKING.EXE" tone="orange" />
        <h2 class="board-title">
          <Eyebrow>目前排行</Eyebrow>
        </h2>
        <div class="board-head" aria-hidden="true">
          <span>名次</span>
          <span>組別</span>
          <span>金額 · 1 分鐘變化</span>
        </div>
        <ol class="board" ref={boardRef}>
          {ranked.map((g) => {
            const delta = (g.total ?? 0) - (before[g.id] ?? 0);
            const name = splitGroupLabel(g.id);
            const long = wan(g.total ?? 0).length > 6;
            return (
              <li key={g.id} data-key={g.id} class={`board-row${g.rank === 1 ? ' board-top' : ''}`}>
                <span class="board-rank">{pad2(g.rank ?? 0)}</span>
                <span class="board-name">
                  <Swatch index={idx.get(g.id) ?? 0} />
                  <span class="group-short">{name.short}</span>
                  {/* 金額位數多、放不下時不放標籤（上方「現在台上」橫條已經寫了組別與倍率） */}
                  {live?.group === g.id && !long && <span class="board-live">台上</span>}
                </span>
                {/* 時段加權會出現小數（如 71.70464 萬），位數多時字縮小，不壓到組名 */}
                <span class={`board-total${long ? ' board-total-long' : ''}`}>
                  <Wan value={g.total ?? 0} ms={350} step={sim ? 10_000 : undefined} />
                  <small>萬</small>
                </span>
                <span class="board-mult">×{multiplierForRank(g.rank ?? 99)}</span>
                <span class="board-nick">{name.nick}</span>
                <span class={`board-delta${delta > 0 ? ' up' : delta < 0 ? ' down' : ''}`}>
                  {delta === 0 ? '—' : `${delta > 0 ? '↑' : '↓'} ${wan(Math.abs(delta))} 萬`}
                </span>
              </li>
            );
          })}
        </ol>
      </aside>
    </main>
  );
}
