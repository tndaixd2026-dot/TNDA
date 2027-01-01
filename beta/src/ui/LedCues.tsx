// 頒獎時跟 LED 牆的視窗有關的按鈕：鼓聲、影片重播、不播了。後台和場控台共用，LED 牆的視窗要在這台電腦上。
import type { Stage } from '../../shared/types.ts';
import type { LedAsk, LedState } from './led.ts';

export function LedCues({ stage, led, ask, btn }: { stage: Stage; led: LedState | null; ask: (a: LedAsk) => void; btn: string }) {
  if (!led || stage.mode !== 'awards') return null;
  const sealed = stage.scene.kind === 'envelope';
  const playing = led.film !== null && !led.trial;
  if (!sealed && !led.again && led.sound) return null;
  // 用滑鼠按完把焦點放開：接著按空白鍵是「公布」，不是再按一次鼓聲
  const on = (a: LedAsk) => (e: MouseEvent) => {
    if (e.detail > 0) (e.currentTarget as HTMLElement).blur();
    ask(a);
  };
  return (
    <div class="led-cues">
      {sealed && (
        <button type="button" class={btn} onClick={on({ ask: led.drum ? 'hush' : 'drum' })}>
          {led.drum ? '停鼓聲' : '放鼓聲'}
        </button>
      )}
      {led.again && (
        <button type="button" class={btn} onClick={on({ ask: 'again' })}>
          {playing ? '影片從頭播' : '再播一次影片'}
        </button>
      )}
      {playing && (
        <button type="button" class={btn} onClick={on({ ask: 'skip' })}>
          不播了，看得獎畫面
        </button>
      )}
      <SoundNote led={led} />
    </div>
  );
}

/** 瀏覽器規定：那個視窗點過一下，才准它出聲 */
export function SoundNote({ led }: { led: LedState }) {
  return led.sound ? null : (
    <p class="led-mute" role="status">
      LED 牆還沒有聲音，到那個視窗點一下就好
    </p>
  );
}
