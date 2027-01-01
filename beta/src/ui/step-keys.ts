// 簡報筆和鍵盤翻頁：→、PageDown、空白鍵＝下一步；←、PageUp＝上一步
import { useEffect, useRef } from 'preact/hooks';

/** on：現在可以翻頁；move 收到 1 或 -1 */
export function useStepKeys(on: boolean, move: (by: 1 | -1) => void) {
  const latest = useRef(move);
  latest.current = move;
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      // 空白鍵：焦點在按鈕、分頁、展開列上時留給它自己，不然想按「上一步」卻提早揭曉下一個獎
      if (e.key === ' ' && t?.closest?.('button, a, summary, label, [role="button"]')) return;
      const fwd = e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ';
      const back = e.key === 'ArrowLeft' || e.key === 'PageUp';
      if (!fwd && !back) return;
      e.preventDefault();
      if (!e.repeat) latest.current(fwd ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [on]);
}
