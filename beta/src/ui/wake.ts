import { useEffect, useState } from 'preact/hooks';

/** 後台的當天頁面、LED 牆和電視的視窗保持螢幕常亮（Screen Wake Lock）；切到別的分頁回來會重新要求 */
export function useWakeLock(enabled: boolean): 'on' | 'off' | 'wait' | 'unsupported' {
  const supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  // null＝還沒要到結果：先不要嚇人
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (!enabled || !supported) return;
    let lock: WakeLockSentinel | null = null;
    let stopped = false;
    async function request() {
      if (stopped || document.visibilityState !== 'visible' || (lock && !lock.released)) return;
      try {
        lock = await navigator.wakeLock.request('screen');
        if (stopped) {
          void lock.release();
          return;
        }
        setOn(true);
        lock.addEventListener('release', () => setOn(false));
      } catch {
        setOn(false);
      }
    }
    void request();
    const onVis = () => void request();
    document.addEventListener('visibilitychange', onVis);
    // 有些瀏覽器要使用者先操作過頁面才給：點一下就再要一次
    window.addEventListener('pointerdown', onVis);
    return () => {
      stopped = true;
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pointerdown', onVis);
      void lock?.release();
      setOn(null);
    };
  }, [enabled, supported]);
  if (!supported) return 'unsupported';
  return on === null ? 'wait' : on ? 'on' : 'off';
}
