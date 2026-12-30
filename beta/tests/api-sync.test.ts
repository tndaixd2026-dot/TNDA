// 即時同步：大螢幕多快看到新的投資（要等真正的時間，所以分開跑）。
import { describe, expect, it } from 'vitest';
import type { PublicState } from '../shared/types.ts';
import { W, base, invest, phase, sleep, useInvestServer } from './kit.ts';

useInvestServer();

describe('即時同步', () => {
  it('大螢幕每秒查詢一次：學生投資後 2 秒內看到新的各組金額；沒變動時只回一小段', async () => {
    await phase('wed', 'open');
    // 模擬大螢幕：每 1 秒呼叫一次 lab_state（帶上手上的版本）
    let version: number | null = null;
    let total2: number | null = null;
    let stop = false;
    let unchangedBytes = 0;
    const screen = (async () => {
      while (!stop) {
        const res = await fetch(`${base}/rest/v1/rpc/lab_state`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ since: version }),
        });
        const text = await res.text();
        const s = JSON.parse(text) as PublicState & { unchanged?: boolean };
        if (s.unchanged) unchangedBytes = text.length;
        else {
          version = s.version;
          total2 = s.courses.wed.groups.find((g) => g.id === '第2組')?.total ?? null;
        }
        await sleep(1000);
      }
    })();
    await sleep(1500);

    const latencies: number[] = [];
    for (const amount of [10, 25, 50]) {
      const t0 = Date.now();
      await invest('甲', '第2組', amount * W);
      while (total2 !== amount * W && Date.now() - t0 < 3000) await sleep(10);
      latencies.push(Date.now() - t0);
      await sleep(Math.random() * 900);
    }
    stop = true;
    await screen;
    console.log(`大螢幕看到新金額的延遲（毫秒，每秒查詢一次）：${latencies.join(', ')}；沒變動時回應 ${unchangedBytes} bytes`);
    expect(Math.max(...latencies)).toBeLessThan(2000);
    expect(unchangedBytes).toBeGreaterThan(0);
    expect(unchangedBytes).toBeLessThan(100);
  });
});
