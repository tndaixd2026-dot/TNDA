// 給最後一排看的投資即時：黑底、粗線、大字，左邊走勢、右邊排行。真的開盤和投資說明第 3 頁共用。
// 字級照電視算（1.38 公尺寬、最後一排約 9.4 公尺遠）：不小於 5rem。
import { useRef } from 'preact/hooks';
import { countdown, wanShort } from '../../shared/format.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import type { HistoryPoint, PublicCourse } from '../../shared/types.ts';
import { Chart } from './Chart.tsx';
import { groupIndexMap, Swatch } from './common.tsx';
import { useFlip, useTween } from './motion.ts';
import { presentingNow } from './Presenting.tsx';

function Total({ value, sim }: { value: number; sim: boolean }) {
  return <>{wanShort(useTween(value, 350, sim ? 10_000 : 1000))}萬</>;
}

export function BigBoard({ pc, points, now, offset = 0, sim = false, label }: { pc: PublicCourse; points: HistoryPoint[]; now: number; offset?: number; sim?: boolean; label: string }) {
  const board = useRef<HTMLOListElement>(null);
  useFlip(board);
  const idx = groupIndexMap(pc);
  const ids = pc.groups.map((g) => g.id);
  // 剛開盤大家都是 0：先不排名次
  const started = pc.groups.some((g) => (g.total ?? 0) > 0);
  const ranked = [...pc.groups].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || (idx.get(a.id) ?? 0) - (idx.get(b.id) ?? 0));
  return (
    <div class="big-board">
      <Chart groups={ids} points={points} now={now} offset={offset} live big sim={sim} label={label} />
      <ol ref={board} aria-label="目前排行">
        {ranked.map((g) => (
          <li key={g.id} data-key={g.id} class={`big-row${started && g.rank === 1 ? ' top' : ''}`}>
            <b>{started && g.rank}</b>
            <Swatch index={idx.get(g.id) ?? 0} />
            <span class="group-short">{splitGroupLabel(g.id).short}</span>
            <span class="big-total">
              <Total value={g.total ?? 0} sim={sim} />
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** 開盤中和暗盤：上面一條是現在台上、剩多久、現在投的加權；下面是走勢和排行，暗盤改成封盤倒數 */
export function BigLive({ pc, points, now, offset, connected }: { pc: PublicCourse; points: HistoryPoint[]; now: number; offset: number; connected: boolean }) {
  const p = presentingNow(pc, now);
  const dark = pc.phase === 'dark';
  const left = pc.darkEndsAt ? pc.darkEndsAt - now : 0;
  const more = pc.groups.some((g) => !pc.presented[g.id]);
  return (
    <div class={`screen big screen-phase-${pc.phase}`}>
      <header class="big-top">
        <h1>{p ? '台上' : dark ? '暗盤中' : '開盤中'}</h1>
        {p ? (
          <>
            <span class="big-who">
              <Swatch index={groupIndexMap(pc).get(p.group) ?? 0} />
              {splitGroupLabel(p.group).short}
            </span>
            <span>
              {p.stage ? p.stage.label : '講評結束'}
              {p.stage && <b class="big-clock">{countdown(p.leftMs)}</b>}
            </span>
            <span class="big-weight">×{p.weight}</span>
          </>
        ) : (
          <span>{dark ? '金額隱藏' : more ? '等下一組上台' : '每一組都上台了'}</span>
        )}
        {!connected && <span class="screen-offline">重新連線中…</span>}
      </header>
      {dark ? (
        <main class="big-dark">
          {p && <p>暗盤中 金額隱藏</p>}
          <div class={`big-left${left <= 10_000 ? ' dark-final' : ''}`} role="timer" aria-live="off">
            <span key={Math.ceil(left / 1000)} class="tick">
              {countdown(left)}
            </span>
          </div>
          <p>倒數結束就封盤，現在還可以改</p>
        </main>
      ) : (
        <main>
          <BigBoard pc={pc} points={points} now={now} offset={offset} label="各組獲得金額的即時走勢" />
        </main>
      )}
    </div>
  );
}
