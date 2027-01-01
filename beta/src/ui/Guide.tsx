// 開盤前的投資說明：大螢幕 3 頁，LED 牆和電視放同一頁。換頁由後台或場控台按，不會自己換。
// 給最後一排看的：黑底、粗字，一頁只講一件事，細節由主持的人口頭講。
// 字級照電視算（1.38 公尺寬、最後一排約 9.4 公尺遠）：重點 8rem 以上，其他字都不小於 5rem。
// 第 3 頁的人、組別、金額都是假的（shared/guide.ts），不碰真的投資資料。
import { useEffect, useRef, useState } from 'preact/hooks';
import { wan } from '../../shared/format.ts';
import { GUIDE_PAGES, POP_MS, SIM_GROUPS, SIM_SPEED, simAt, type SimFrame } from '../../shared/guide.ts';
import { BUDGET, multiplierForRank, PRESENT_STAGES } from '../../shared/rules.ts';
import chick from '../assets/chick.png';
import { Chart } from './Chart.tsx';
import { seriesColor } from './common.tsx';
import { useFlip } from './motion.ts';
import { Wan } from './y2k.tsx';

export function Guide({ page, connected }: { page: number; connected: boolean }) {
  const Page = [HowTo, HowPaid, Crowd][page];
  return (
    <div class={`screen guide guide-${page + 1}`}>
      <header class="guide-top">
        <h1>{GUIDE_PAGES[page]}</h1>
        {page === 2 && <span class="guide-demo">示範，人和金額都是假的</span>}
        {!connected && <span class="screen-offline">重新連線中…</span>}
      </header>
      <Page key={page} />
    </div>
  );
}

/** 這一頁打開多久了，每 stepMs 更新一次 */
function useElapsed(stepMs: number): number {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const id = setInterval(() => setMs(Date.now() - start), stepMs);
    return () => clearInterval(id);
  }, [stepMs]);
  return ms;
}

// ---------- 第 1 頁：怎麼投 ----------

function HowTo() {
  return (
    <main class="guide-how">
      <ol>
        <li>
          <b>1</b>
          <span>掃名牌背面左邊</span>
          <QrMark />
        </li>
        <li>
          <b>2</b>
          <span>選一組，按</span>
          <i class="guide-plus">＋</i>
        </li>
        <li>
          <b>3</b>
          <span>100 萬要投完</span>
        </li>
      </ol>
      <Taps />
    </main>
  );
}

/** QR code 的圖示（假的，掃不出東西） */
function QrMark() {
  const eye = (x: number, y: number) => <path d={`M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5zM${x + 2} ${y + 2}h3v3h-3z`} />;
  return (
    <svg class="guide-qr" viewBox="-1.5 -1.5 20 20" role="img" aria-label="QR code">
      <rect x="-1.5" y="-1.5" width="20" height="20" class="paper" />
      <g fill-rule="evenodd">
        {eye(0, 0)}
        {eye(10, 0)}
        {eye(0, 10)}
        <path d="M8 1h1v2h-1zM8 5h1v3h-1zM1 8h3v1h-3zM5 8h2v1h-2zM10 8h2v2h-2zM14 8h3v1h-3zM8 10h2v2h-2zM12 11h3v2h-3zM16 11h1v3h-1zM9 13h2v1h-2zM8 15h3v2h-3zM12 14h2v3h-2zM15 15h2v2h-2z" />
      </g>
    </svg>
  );
}

/** 示範按 ＋：先投 A 組，再投 B 組，投到剩 0 */
const TAP = 100_000;
const TAPS = BUDGET / TAP;
const TAP_MS = 800;
/** 投完停一下再從頭來 */
const TAP_REST = 4;

function Taps() {
  const n = Math.min(Math.floor(useElapsed(100) / TAP_MS) % (TAPS + TAP_REST), TAPS);
  const half = TAPS / 2;
  const g = n > half ? 1 : 0;
  return (
    <div class="guide-tap" aria-hidden="true">
      <div class="gt-left">
        剩 <b>{wan(BUDGET - n * TAP)}</b> 萬
      </div>
      <div class="gt-group">{SIM_GROUPS[g]}</div>
      <div class="gt-amount">
        <b>{wan((n - g * half) * TAP)}</b> 萬
      </div>
      <div class="gt-plus">＋{n > 0 && <i key={n} />}</div>
    </div>
  );
}

// ---------- 第 2 頁：怎麼算 ----------

/** 舉例：簡報時投了 50 萬，那一組最後第 1 名 */
const EG = 500_000;

function HowPaid() {
  const pitch = PRESENT_STAGES[0].weight;
  const first = multiplierForRank(1);
  return (
    <main class="guide-paid">
      <div class="guide-terms">
        <Term head={`${PRESENT_STAGES[0].label}時就投`} rows={PRESENT_STAGES.map((s) => [s.label, s.weight])} />
        <b class="guide-op">×</b>
        <Term head="投中前三名" rows={[1, 2, 3].map((r) => [`第 ${r} 名`, multiplierForRank(r)])} />
      </div>
      <p class="guide-eg">
        {wan(EG)} 萬 <i>×</i> <b>{pitch}</b> <i>×</i> <b>{first}</b> <i>＝</i> <strong>{wan(Math.round(EG * pitch * first))} 萬</strong>
      </p>
    </main>
  );
}

function Term({ head, rows }: { head: string; rows: [label: string, x: number][] }) {
  return (
    <section class="guide-term">
      <h2>{head}</h2>
      <ol>
        {rows.map(([label, x]) => (
          <li key={label}>
            <span>{label}</span>
            <b>×{x}</b>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ---------- 第 3 頁：很多人同時投 ----------

function Crowd() {
  const f = simAt(useElapsed(50));
  // 從頭再演時整個換新的，不然金額和名次會從上一遍的最後倒退回來
  return <CrowdRound key={f.round} f={f} />;
}

function CrowdRound({ f }: { f: SimFrame }) {
  const board = useRef<HTMLOListElement>(null);
  useFlip(board);
  const ranked = f.pc.groups.map((g, i) => ({ ...g, i })).sort((a, b) => a.rank! - b.rank! || a.i - b.i);
  return (
    <main class="guide-crowd">
      <Chart groups={SIM_GROUPS} points={f.points} now={f.now} live sim label="示範：各組金額的走勢" />
      <ol class="guide-board" ref={board}>
        {ranked.map((g) => (
          <li key={g.id} data-key={g.id} class={g.rank === 1 ? 'top' : undefined}>
            <b>{g.rank}</b>
            <span class="swatch" style={{ background: seriesColor(g.i) }} />
            <span>{g.id}</span>
            <span class="guide-total">
              <Wan value={g.total!} ms={350} step={10_000} />萬
            </span>
          </li>
        ))}
      </ol>
      <div class="guide-people" aria-hidden="true">
        {f.last.map((n, person) => {
          const bet = n >= 0 && f.now - f.at(n) < POP_MS * SIM_SPEED ? f.bets[n] : null;
          return (
            <span key={person} style={bet ? { '--bet': seriesColor(bet.group) } : undefined}>
              <img src={chick} alt="" class={bet ? 'hop' : undefined} />
              {bet?.pop && (
                <i key={n}>
                  {SIM_GROUPS[bet.group][0]}+{wan(bet.amount)}
                </i>
              )}
            </span>
          );
        })}
      </div>
    </main>
  );
}
