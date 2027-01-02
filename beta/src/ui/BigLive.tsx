// 給最後一排看的投資即時：黑底、粗線、大字，左邊走勢、右邊排行。真的開盤和投資說明第 3 頁共用。
// 字級照電視算（1.38 公尺寬、最後一排約 9.4 公尺遠）：不小於 5rem。
// 大螢幕只寫組名，不寫第幾組。線尾的方塊和排行前面的方塊一樣：同一個顏色、同一個名次。
import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';
import { countdown, wanShort } from '../../shared/format.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import type { HistoryPoint, PublicCourse } from '../../shared/types.ts';
import { Chart } from './Chart.tsx';
import { groupIndexMap, seriesColor, Swatch } from './common.tsx';
import { Crowd } from './Crowd.tsx';
import { useFlip, useTween } from './motion.ts';
import { presentingNow } from './Presenting.tsx';
import { BIG_STYLE, CROWD } from './screens.ts';

function Total({ value, sim }: { value: number; sim: boolean }) {
  return (
    <>
      {wanShort(useTween(value, 350, sim ? 10_000 : 1000))}
      <i>萬</i>
    </>
  );
}

/** 組名最長 10 個字：超過 8 個字寬的壓扁一點，字高不變，走勢才有位置 */
const MAX_EM = 8.4;
function Name({ group }: { group: string }) {
  const { short, nick } = splitGroupLabel(group);
  const text = nick || short;
  const em = [...text].reduce((n, c) => n + (c.charCodeAt(0) < 0x2e80 ? 0.6 : 1), 0);
  return (
    <span class="big-name" style={em > MAX_EM ? { width: `${MAX_EM}em` } : undefined}>
      <span style={em > MAX_EM ? { transform: `scaleX(${MAX_EM / em})` } : undefined}>{text}</span>
    </span>
  );
}

interface BoardProps {
  pc: PublicCourse;
  points: HistoryPoint[];
  now: number;
  offset?: number;
  sim?: boolean;
  label: string;
  /** 放在走勢上面 */
  children?: ComponentChildren;
}

export function BigBoard({ pc, points, now, offset = 0, sim = false, label, children }: BoardProps) {
  const board = useRef<HTMLOListElement>(null);
  useFlip(board);
  const idx = groupIndexMap(pc);
  // 剛開盤大家都是 0：先不排名次
  const started = pc.groups.some((g) => (g.total ?? 0) > 0);
  const rank = new Map(pc.groups.map((g) => [g.id, started ? String(g.rank ?? '') : '']));
  const ranked = [...pc.groups].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || (idx.get(a.id) ?? 0) - (idx.get(b.id) ?? 0));
  return (
    <div class="big-board">
      <section>
        {children}
        <Chart groups={pc.groups.map((g) => g.id)} points={points} now={now} offset={offset} live big tag={sim ? undefined : (g) => rank.get(g) ?? ''} sim={sim} label={label} />
      </section>
      <ol ref={board} aria-label="目前排行" style={{ '--rows': ranked.length }}>
        {ranked.map((g) => (
          <li key={g.id} data-key={g.id} data-group={splitGroupLabel(g.id).short} class={`big-row${started && g.rank === 1 ? ' top' : ''}`}>
            <b style={{ '--c': seriesColor(idx.get(g.id) ?? 0) }}>{rank.get(g.id)}</b>
            <Name group={g.id} />
            <span class="big-total">
              <Total value={g.total ?? 0} sim={sim} />
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

interface LiveProps {
  pc: PublicCourse;
  points: HistoryPoint[];
  now: number;
  offset: number;
  connected: boolean;
  /** 盤況的版本：有人登入、投資就會變 */
  version: number;
}

/** 開盤中和暗盤：上面一條是台上那組和現在投的加權；中間是這一段剩多久、走勢和排行，暗盤改成封盤倒數；最下面是登入的人 */
export function BigLive({ pc, points, now, offset, connected, version }: LiveProps) {
  const dark = pc.phase === 'dark';
  const on = presentingNow(pc, now);
  // 最後一組講完才進暗盤：只倒數封盤
  const p = dark && !on?.stage ? null : on;
  const left = pc.darkEndsAt ? pc.darkEndsAt - now : 0;
  const more = pc.groups.some((g) => !pc.presented[g.id]);
  const stage = p && (
    <p class="big-stage">
      {p.stage ? p.stage.label : '講評結束'}
      {p.stage && <b class="big-clock">{countdown(p.leftMs)}</b>}
    </p>
  );
  return (
    <div class={`screen big screen-phase-${pc.phase}${BIG_STYLE}`}>
      <header class="big-top">
        <h1>{p ? '台上' : dark ? '暗盤中' : '開盤中'}</h1>
        {p ? (
          <>
            <span class="big-who">
              <Swatch index={groupIndexMap(pc).get(p.group) ?? 0} />
              <Name group={p.group} />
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
          {p && (
            <div class="big-dark-top">
              {stage}
              <p>暗盤中 金額隱藏</p>
            </div>
          )}
          <div class={`big-left${left <= 10_000 ? ' dark-final' : ''}`} role="timer" aria-live="off">
            <span key={Math.ceil(left / 1000)} class="tick">
              {countdown(left)}
            </span>
          </div>
          <p>倒數結束就封盤，現在還可以改</p>
        </main>
      ) : (
        <main>
          <BigBoard pc={pc} points={points} now={now} offset={offset} label="各組獲得金額的即時走勢">
            {stage}
          </BigBoard>
        </main>
      )}
      {CROWD && <Crowd pc={pc} version={version} />}
    </div>
  );
}
