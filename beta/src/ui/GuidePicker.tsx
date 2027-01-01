// 投資說明的遙控：直接點要放哪一頁，也可以上一頁、下一頁。後台「當天現場」和場控台共用。
import { GUIDE_PAGES } from '../../shared/guide.ts';
import { useStepKeys } from './step-keys.ts';

export function GuidePicker({
  page,
  busy = false,
  paused = false,
  btn,
  pick,
}: {
  /** 現在放第幾頁（0 起算），null＝沒有在放 */
  page: number | null;
  busy?: boolean;
  /** 確認框開著時，鍵盤先不翻頁 */
  paused?: boolean;
  btn: string;
  pick: (page: number | null) => void;
}) {
  const go = (to: number) => {
    if (!busy && to in GUIDE_PAGES) pick(to);
  };
  useStepKeys(page !== null && !paused, (by) => page !== null && go(page + by));
  return (
    <>
      <div class="guide-pages" role="group" aria-label="投資說明的頁數">
        {GUIDE_PAGES.map((name, i) => (
          <button key={name} type="button" class={page === i ? 'on' : undefined} aria-pressed={page === i} disabled={busy} onClick={() => go(i)}>
            <span>{i + 1}</span>
            {name}
          </button>
        ))}
      </div>
      <div class="guide-steps">
        <button type="button" class={btn} disabled={busy || !page} onClick={() => page !== null && go(page - 1)}>
          ← 上一頁
        </button>
        <button type="button" class={btn} disabled={busy || page === null || page === GUIDE_PAGES.length - 1} onClick={() => page !== null && go(page + 1)}>
          下一頁 →
        </button>
        <button type="button" class={btn} disabled={busy || page === null} onClick={() => pick(null)}>
          收起來
        </button>
      </div>
    </>
  );
}
