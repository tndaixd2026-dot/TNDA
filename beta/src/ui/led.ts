// 場控台、後台和 LED 牆的視窗在同一台電腦的同一個瀏覽器時，用 BroadcastChannel 直接說話：放鼓聲、試播、重播、不播了。
// 公布哪一組得獎不走這裡，是伺服器的流程；後台在別台電腦時，LED 牆一樣會自己播。
import { useEffect, useRef, useState } from 'preact/hooks';
import { channel } from './films.ts';

const NAME = 'lab-led';

export type LedAsk = { ask: 'hello' | 'drum' | 'hush' | 'skip' | 'again' } | { ask: 'try'; film: string };

/** LED 牆的視窗現在的樣子 */
export interface LedState {
  /** 走到頒獎的第幾步；沒有在放頒獎是 null */
  step: number | null;
  /** 瀏覽器准不准它出聲（那個視窗要先點過一下） */
  sound: boolean;
  drum: boolean;
  /** 正在播哪一支 */
  film: string | null;
  /** 播的是試播，不是頒獎 */
  trial: boolean;
  /** 現在這一步有影片可以再播一次 */
  again: boolean;
}

/** LED 牆的視窗用：說自己的樣子，收指令 */
export function useLedHost(state: LedState, onAsk: (a: LedAsk) => void) {
  const ch = useRef<BroadcastChannel | null>(null);
  const now = useRef({ state, onAsk });
  now.current = { state, onAsk };
  useEffect(() => {
    const c = (ch.current = channel(NAME));
    if (!c) return;
    c.onmessage = (e: MessageEvent<LedAsk | { led: unknown }>) => {
      if (!('ask' in e.data)) return;
      if (e.data.ask === 'hello') c.postMessage({ led: now.current.state });
      else now.current.onAsk(e.data);
    };
    const gone = () => c.postMessage({ led: null });
    window.addEventListener('pagehide', gone);
    return () => {
      window.removeEventListener('pagehide', gone);
      gone();
      c.close();
    };
  }, []);
  useEffect(() => ch.current?.postMessage({ led: state }), [JSON.stringify(state)]);
}

/** 場控台、後台用。LED 牆的視窗不在這台電腦、或還沒打開時是 null */
export function useLed(): [LedState | null, (a: LedAsk) => void] {
  const [led, setLed] = useState<LedState | null>(null);
  const ch = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    const c = (ch.current = channel(NAME));
    if (!c) return;
    c.onmessage = (e: MessageEvent<LedAsk | { led: LedState | null }>) => {
      if (!('led' in e.data)) return;
      setLed(e.data.led);
      // 有一個關掉了：還有別的開著就會馬上回
      if (e.data.led === null) c.postMessage({ ask: 'hello' } satisfies LedAsk);
    };
    c.postMessage({ ask: 'hello' } satisfies LedAsk);
    return () => c.close();
  }, []);
  return [led, (a) => ch.current?.postMessage(a)];
}
