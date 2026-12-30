// 加權與倍率說明：
// 1. 時段加權（下單當下決定）：該組簡報 ×1.4、演示 ×1.2、講評 ×1.1、其他時間 ×1
// 2. 名次倍率（封盤後決定）：第 1 名 ×3、第 2 名 ×2、第 3 名 ×1.5、其餘 ×1
// 橘底只給「現在」的時段；沒有現在的時候都不上色。
import { multiplierForRank, PRESENT_STAGES, type PresentStage } from '../../shared/rules.ts';

/** 現在的時段；other：開盤中但沒有人在加權時段；null：還沒開盤、已封盤，或只是說明 */
export type CurrentStage = PresentStage['key'] | 'other' | null;

interface Tier {
  key: string;
  label: string;
  sub?: string;
  mult: number;
}

const RANK_TIERS: Tier[] = [
  { key: '1', label: '第 1 名', mult: multiplierForRank(1) },
  { key: '2', label: '第 2 名', mult: multiplierForRank(2) },
  { key: '3', label: '第 3 名', mult: multiplierForRank(3) },
  { key: '4', label: '第 4 名起', mult: multiplierForRank(4) },
];

const STAGE_TIERS: Tier[] = [
  ...PRESENT_STAGES.map((s) => ({ key: s.key, label: s.label, sub: `${s.ms / 60_000} 分鐘`, mult: s.weight })),
  { key: 'other', label: '其他時間', mult: 1 },
];

function Tiers({ items, current }: { items: Tier[]; current?: string | null }) {
  return (
    <ol class="payout-tiers">
      {items.map((t) => (
        <li key={t.key} class={`payout-tier${t.key === current ? ' is-now' : ''}`}>
          <span class="payout-rank">{t.label}</span>
          <span class="payout-mult">×{t.mult}</span>
          {t.key === current ? <span class="payout-tier-now">現在</span> : t.sub && <span class="payout-tier-sub">{t.sub}</span>}
        </li>
      ))}
    </ol>
  );
}

/**
 * size="screen"：大螢幕（rem，跟著螢幕縮放）；size="phone"：學生手機。
 * compact：只顯示兩排倍率，不顯示公式與舉例。
 */
export function PayoutTable({
  size = 'phone',
  compact = false,
  current = null,
}: {
  size?: 'screen' | 'phone';
  compact?: boolean;
  current?: CurrentStage;
}) {
  return (
    <section class={`payout payout-${size}${compact ? ' payout-compact' : ''}`} aria-label="加權與倍率">
      <div class="payout-head">
        <span class="payout-title">① 時段加權</span>
        <span class="payout-sub">某組上台時投它</span>
      </div>
      <Tiers items={STAGE_TIERS} current={current} />
      <div class="payout-head payout-head-2">
        <span class="payout-title">② 名次倍率</span>
        <span class="payout-sub">封盤後依排名</span>
      </div>
      <Tiers items={RANK_TIERS} />
      {!compact && (
        <p class="payout-formula">
          報酬 ＝ 投資 × 時段加權 × 名次倍率
          <span class="payout-eg">例：簡報時投第 1 名 50 萬 → 210 萬</span>
        </p>
      )}
    </section>
  );
}
