// 開盤前的投資說明：大螢幕 3 頁，LED 牆和電視放同一頁。換頁由後台或場控台按，不會自己換。
// 第 3 頁的人、組別、金額都是假的（shared/guide.ts），不碰真的投資資料。
import { useEffect, useState } from 'preact/hooks';
import { clockTime, wan } from '../../shared/format.ts';
import { GUIDE_PAGES, POP_MS, SIM_GROUPS, SIM_SPEED, simAt } from '../../shared/guide.ts';
import { BUDGET, multiplierForRank, PRESENT_STAGES } from '../../shared/rules.ts';
import chick from '../assets/chick.png';
import { Logo, pad2, seriesColor, THEME } from './common.tsx';
import { LiveView } from './LiveView.tsx';

export function Guide({ page, now, connected }: { page: number; now: number; connected: boolean }) {
  const Page = [HowTo, HowPaid, Crowd][page];
  return (
    <div class={`screen guide guide-${page + 1}`}>
      <header class="screen-header">
        <div class="screen-title">
          <Logo tone={page === 2 ? 'white' : 'black'} size={56} />
          <span class="screen-title-text">
            <span class="screen-kicker">期末提報「{THEME}」 · PitchMarket</span>
            <span class="screen-course">投資說明</span>
          </span>
        </div>
        {page === 2 && <span class="guide-demo">示範，人和金額都是假的</span>}
        <div class="screen-stats">
          <span class="stage-progress">
            {pad2(page + 1)} / {pad2(GUIDE_PAGES.length)}
          </span>
          <span class="screen-clock">{clockTime(now)}</span>
          {!connected && <span class="screen-offline">重新連線中…</span>}
        </div>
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

const STEPS: { title: string; note: string }[] = [
  { title: '掃名牌背面左邊的 QR code', note: '帳號和密碼也印在那裡' },
  { title: '選一組，按 ＋ 投錢', note: '每人 100 萬，只能投別組，可以 all in' },
  { title: '封盤前都可以改', note: '最後 5 分鐘是暗盤，看不到各組金額' },
  { title: '100 萬要投完', note: '沒投完的錢，從你們組扣' },
];

function HowTo() {
  return (
    <main class="guide-how">
      <div class="guide-how-text">
        <h1>
          用 100 萬
          <br />
          投你看好的組
        </h1>
        <ol>
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <span class="guide-num">{pad2(i + 1)}</span>
              <strong>{s.title}</strong>
              <span>{s.note}</span>
            </li>
          ))}
        </ol>
      </div>
      <Phone />
    </main>
  );
}

/** 手機上照順序按的鍵：第幾組、加還是減 */
const TAPS: [group: number, by: 1 | -1][] = [[0, 1], [0, 1], [0, 1], [1, 1], [1, 1], [0, -1], [2, 1], [2, 1]];
const TAP_MS = 1100;
/** 按完停一下再從頭來 */
const TAP_REST = 3;

function Phone() {
  const beat = Math.floor(useElapsed(100) / TAP_MS) % (TAPS.length + TAP_REST);
  const done = TAPS.slice(0, beat);
  const hit = done[done.length - 1];
  const got = [0, 1, 2].map((g) => done.reduce((sum, [to, by]) => sum + (to === g ? by * 100_000 : 0), 0));
  const left = BUDGET - got.reduce((a, b) => a + b, 0);
  return (
    <div class="guide-phone" aria-hidden="true">
      <div class="gp-wallet">
        <img src={chick} alt="" />
        <span class="gp-name">你的名字</span>
        <span class="gp-label">可用餘額</span>
        <span class="gp-left">
          {wan(left)}
          <small>萬</small>
        </span>
      </div>
      <div class="gp-step">
        <span>每按一次</span>
        <i>1 萬</i>
        <i>5 萬</i>
        <i class="on">10 萬</i>
      </div>
      {got.map((amount, g) => (
        <div class="gp-group" key={g}>
          <span class="gp-group-name">
            <span class="swatch" style={{ background: seriesColor(g) }} />
            {SIM_GROUPS[g]}
          </span>
          <span class={`gp-btn${amount ? '' : ' off'}`}>−{hit && hit[0] === g && hit[1] < 0 && <i key={beat} class="gp-tap" />}</span>
          <span class="gp-amount">
            我投 <b>{wan(amount)}</b> 萬
          </span>
          <span class="gp-btn plus">＋{hit && hit[0] === g && hit[1] > 0 && <i key={beat} class="gp-tap" />}</span>
        </div>
      ))}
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
      <h1>簡報時就投，投中前三名，賺最多</h1>
      <div class="guide-sum">
        <Term head="你投的錢" note="最多 100 萬" value={wan(EG)} unit="萬" />
        <b class="guide-op">×</b>
        <Term
          head="時段加權"
          note="那一組上台時投它"
          value={String(pitch)}
          rows={[...PRESENT_STAGES.map((s) => ({ label: s.label, sub: `${s.ms / 60_000} 分鐘`, x: s.weight })), { label: '其他時間', x: 1 }]}
        />
        <b class="guide-op">×</b>
        <Term head="名次倍率" note="封盤後，那一組第幾名" value={String(first)} rows={[1, 2, 3, 4].map((r) => ({ label: r < 4 ? `第 ${r} 名` : '第 4 名起', x: multiplierForRank(r) }))} />
        <b class="guide-op">＝</b>
        <Term head="你的報酬" note="簡報時投了第 1 名" value={wan(Math.round(EG * pitch * first))} unit="萬" win />
      </div>
      <ul class="guide-prizes">
        <li>
          <strong>股神獎</strong>報酬最多的人
        </li>
        <li>
          <strong>一飛沖天獎</strong>拿到最多錢的組
        </li>
      </ul>
    </main>
  );
}

function Term({ head, note, value, unit, rows, win }: { head: string; note?: string; value: string; unit?: string; rows?: { label: string; sub?: string; x: number }[]; win?: boolean }) {
  return (
    <section class={`guide-term${rows ? ' has-rows' : ''}${win ? ' win' : ''}`}>
      <h2>{head}</h2>
      {note && <p>{note}</p>}
      {rows ? (
        <ol>
          {rows.map((r, i) => (
            <li key={r.label} class={i === 0 ? 'on' : undefined}>
              <span>
                {r.label}
                {r.sub && <small>{r.sub}</small>}
              </span>
              <b>×{r.x}</b>
            </li>
          ))}
        </ol>
      ) : (
        <div class="guide-big">
          {value}
          <small>{unit}</small>
        </div>
      )}
    </section>
  );
}

// ---------- 第 3 頁：很多人同時投 ----------

function Crowd() {
  const f = simAt(useElapsed(50));
  return (
    <div class="guide-crowd">
      <LiveView pc={f.pc} points={f.points} now={f.now} sim />
      <div class="guide-people" aria-hidden="true">
        {f.last.map((n, person) => {
          const bet = n >= 0 && f.now - f.at(n) < POP_MS * SIM_SPEED ? f.bets[n] : null;
          return (
            <span key={person}>
              <img src={chick} alt="" class={bet ? 'hop' : undefined} />
              {bet?.pop && (
                <i key={n}>
                  <span class="swatch" style={{ background: seriesColor(bet.group) }} />
                  {SIM_GROUPS[bet.group]} ＋{wan(bet.amount)} 萬
                </i>
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}
