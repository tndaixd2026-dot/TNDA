// 封盤結算：和 TypeScript 參考實作（shared/rules.ts）逐一比對隨機盤面。
import { describe, expect, it } from 'vitest';
import { BUDGET, computeResults } from '../shared/rules.ts';
import type { Results } from '../shared/types.ts';
import { W, reset, me, invest, phase, adminResults, presentAt, lotsByName, useInvestServer } from './kit.ts';

useInvestServer();

describe('封盤結算（隨機盤面）', () => {
  it('和 TypeScript 參考實作（shared/rules.ts）逐一比對：40 組隨機盤面結果完全相同', async () => {
    let seed = 20260114;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let round = 0; round < 40; round++) {
      const nGroups = 2 + Math.floor(rand() * 6);
      const members = Array.from({ length: 3 + Math.floor(rand() * 10) }, (_, i) => ({
        name: `學生${round}-${i}`,
        group: `第${1 + Math.floor(rand() * nGroups)}組`,
      }));
      // 組別由名單決定（沒有組員的組不存在），依組號排序
      const groups = [...new Set(members.map((m) => m.group))].sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1)));
      if (groups.length < 2) continue;
      await reset({ roster: members.map((m) => ({ name: m.name, course: 'wed' as const, group: m.group })) });
      await phase('wed', 'open');
      const allocs: Record<string, Record<string, number>> = {};
      const present = new Set<string>();
      for (const m of members) {
        const roll = rand();
        if (roll < 0.15) continue; // 缺席
        await me(m.name);
        present.add(m.name);
        if (roll < 0.3) continue; // 出席但沒投
        let left = BUDGET;
        for (const g of groups) {
          if (g === m.group || left === 0) continue;
          // 金額有整萬、也有零碎到 1 元的
          const amount = Math.min(left, rand() < 0.5 ? Math.floor(rand() * 6) * 10 * W : Math.floor(rand() * 50 * W));
          if (amount === 0) continue;
          // 隨機讓某組在報告中（不同時段 ×1.4／×1.2／×1.1／×1）
          await presentAt(rand() < 0.6 ? g : null, Math.floor(rand() * 20 * 60_000));
          const r = await invest(m.name, g, amount);
          expect(r.error).toBeUndefined();
          left -= amount;
          // 有時候再調低（先扣最晚投的）或追加
          if (rand() < 0.3) {
            await presentAt(rand() < 0.6 ? g : null, Math.floor(rand() * 20 * 60_000));
            const next = rand() < 0.5 ? Math.floor(amount / 3) : Math.min(amount + left, amount + Math.floor(rand() * 20 * W));
            expect((await invest(m.name, g, next)).error).toBeUndefined();
            left -= next - amount;
          }
        }
      }
      await phase('wed', 'close');
      const sql = await adminResults('wed');
      const ts = computeResults(groups, members, allocs, (n) => present.has(n), await lotsByName());
      const norm = (r: Results) => ({
        groups: r.groups.map((g) => ({ ...g, deductions: [...g.deductions].sort((a, b) => a.name.localeCompare(b.name)) })),
        investors: [...r.investors].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name)),
        rocket: r.rocket,
        stockGods: [...r.stockGods].sort(),
      });
      expect(norm(sql)).toEqual(norm(ts));
    }
  }, 60_000);
});
