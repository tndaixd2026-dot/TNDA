// 管理員 ③ 結算輸出：兩場的得獎結果、完整排名、下載 CSV；天使投資獎也可以在這裡改。
import { useEffect, useState } from 'preact/hooks';
import { resultsCsv } from '../../shared/csv.ts';
import { signedWan, wan } from '../../shared/format.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import { COURSE_IDS, COURSE_SHORT, courseLabel, type CourseId, type Results } from '../../shared/types.ts';
import { rpc } from '../api.ts';
import { Card, Eyebrow, PhaseBadge } from '../ui/common.tsx';
import { AngelCard } from './AdminEvent.tsx';
import type { AdminCtx } from './AdminLive.tsx';
import { downloadBlob } from './AdminPrep.tsx';

export function ResultsTab({ ctx }: { ctx: AdminCtx }) {
  const courses = COURSE_IDS.filter((c) => ctx.ov.courses[c].groups.length > 0);
  return (
    <>
      {courses.map((c) => (
        <CourseResults key={c} ctx={ctx} c={c} />
      ))}
      {courses.length === 0 && (
        <Card>
          <p class="muted">還沒有名單</p>
        </Card>
      )}
      <AngelCard ov={ctx.ov} act={ctx.act} busy={ctx.busy} />
    </>
  );
}

function CourseResults({ ctx, c }: { ctx: AdminCtx; c: CourseId }) {
  const { pw, pub, ov, notify } = ctx;
  const pc = pub.courses[c];
  const closed = pc.phase === 'closed';
  const [r, setR] = useState<Results | null>(null);
  // 封盤（或取消封盤）時重新抓一次結算
  useEffect(() => {
    if (!closed) {
      setR(null);
      return;
    }
    let stop = false;
    rpc<Results>('lab_admin_results', { pw, course: c })
      .then((x) => !stop && setR(x))
      .catch((err) => notify((err as Error).message, 'error'));
    return () => {
      stop = true;
    };
  }, [closed, pc.closedAt]);

  const angel = ov.courses[c].angel;
  return (
    <Card class="result-card-admin">
      <div class="result-head">
        <h2 class="card-title">
          <Eyebrow>{courseLabel(c)}</Eyebrow>
        </h2>
        <PhaseBadge phase={pc.phase} />
        {closed && <span class={ov.courses[c].godRevealed ? 'order-saved' : 'muted'}>{ov.courses[c].godRevealed ? '已在頒獎揭曉' : '尚未揭曉（頒獎時才公開）'}</span>}
      </div>
      {!closed && <p class="muted">封盤後才有結果</p>}
      {closed && r && (
        <>
          <div class="award-row">
            <div class="award-box">
              <span class="award-name">TNDA 天使投資獎</span>
              <strong>{angel.length ? angel.map((g) => splitGroupLabel(g).short).join('、') : '還沒選'}</strong>
            </div>
            <div class="award-box">
              <span class="award-name">一飛沖天獎</span>
              <strong>{r.rocket.map((g) => splitGroupLabel(g).short).join('、') || '—'}</strong>
            </div>
            <div class="award-box">
              <span class="award-name">股神獎</span>
              <strong>{r.stockGods.length ? r.stockGods.join('、') : '沒有人投資'}</strong>
            </div>
          </div>
          <h3 class="sub-title">組別排名</h3>
          <div class="table-scroll" tabIndex={0} role="region" aria-label={`${courseLabel(c)}組別排名`}>
            <table class="data-table">
              <thead>
                <tr>
                  <th>名次</th>
                  <th>組別</th>
                  <th class="num">投資（加權後）</th>
                  <th class="num">倒扣</th>
                  <th class="num">最終金額</th>
                  <th class="num">倍率</th>
                </tr>
              </thead>
              <tbody>
                {r.groups.map((g) => (
                  <tr key={g.group}>
                    <td>{g.rank}</td>
                    <td class="result-group">{g.group}</td>
                    <td class="num">{wan(g.raw)} 萬</td>
                    <td class="num">{g.penalty ? `${signedWan(-g.penalty)} 萬` : '—'}</td>
                    <td class="num">
                      <strong>{wan(g.final)} 萬</strong>
                    </td>
                    <td class="num">×{g.multiplier}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3 class="sub-title">個人報酬（前 5 名）</h3>
          <div class="table-scroll" tabIndex={0} role="region" aria-label={`${courseLabel(c)}個人報酬前 5 名`}>
            <table class="data-table">
              <thead>
                <tr>
                  <th>名次</th>
                  <th>姓名</th>
                  <th>組別</th>
                  <th class="num">報酬</th>
                </tr>
              </thead>
              <tbody>
                {r.investors.slice(0, 5).map((i) => (
                  <tr key={i.name}>
                    <td>{i.rank}</td>
                    <td>{i.name}</td>
                    <td>{splitGroupLabel(i.group).short}</td>
                    <td class="num">{wan(i.payout)} 萬</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div class="btn-row">
            <button
              class="btn btn-primary btn-lg"
              onClick={() =>
                void downloadBlob(new Blob([resultsCsv(c, r)], { type: 'text/csv;charset=utf-8' }), `投資結果-${COURSE_SHORT[c]}.csv`)
              }
            >
              下載完整結果 CSV
            </button>
          </div>
        </>
      )}
    </Card>
  );
}
