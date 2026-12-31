// 管理員的三級確認：
// 1. 照流程走的下一步：直接按（一般 <button>）
// 2. 會改變盤況的（開盤、進暗盤）：ArmButton，按一下變成「再按一次確認」，3 秒內再按才執行
// 3. 流程外的（立即封盤、取消封盤、重新計時…）：useConfirm 的頁面內大確認框
import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

const ARM_MS = 3000;

export function ArmButton({
  class: cls = '',
  disabled,
  onConfirm,
  children,
  armedText = '再按一次確認',
}: {
  class?: string;
  disabled?: boolean;
  onConfirm: () => void;
  children: ComponentChildren;
  armedText?: string;
}) {
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  // 按鈕被停用（例如狀態變了）就取消「待確認」
  useEffect(() => {
    if (disabled) {
      clear();
      setArmed(false);
    }
  }, [disabled]);
  return (
    <>
      <button
        type="button"
        class={`${cls}${armed ? ' armed' : ''}`}
        disabled={disabled}
        onClick={() => {
          if (!armed) {
            setArmed(true);
            clear();
            timer.current = setTimeout(() => setArmed(false), ARM_MS);
            return;
          }
          clear();
          setArmed(false);
          onConfirm();
        }}
      >
        {armed ? (
          <>
            <span class="arm-text">{armedText}</span>
            <span class="arm-what">{children}</span>
            <span class="arm-bar" aria-hidden="true" />
          </>
        ) : (
          children
        )}
      </button>
      {/* 只在按第一下時唸「再按一次」：按鈕裡有每秒在變的倒數，不能整顆當成即時區 */}
      <span class="ads-sr" role="status">
        {armed ? armedText : null}
      </span>
    </>
  );
}

export interface ConfirmOptions {
  title: string;
  body?: ComponentChildren;
  ok: string;
  /** 左邊「不做」那顆的字；標題本身就有「取消」時要換掉，免得兩顆都叫取消 */
  cancel?: string;
  tone?: 'accent' | 'danger';
}

interface Pending extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

/** 頁面內的大確認框（取代瀏覽器的 confirm：字大、按鈕大、不會誤按到瀏覽器的「取消」） */
export function useConfirm() {
  const [req, setReq] = useState<Pending | null>(null);
  const ask = useCallback(
    (o: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setReq({ ...o, resolve });
      }),
    [],
  );
  const close = (ok: boolean) => {
    req?.resolve(ok);
    setReq(null);
  };
  const box = useRef<HTMLDivElement | null>(null);
  // 打開時焦點移到「取消」，Tab 只在框裡繞，Esc 關掉，關掉後焦點回到原本的按鈕
  useLayoutEffect(() => {
    if (!req) return;
    const before = document.activeElement as HTMLElement | null;
    const buttons = () => [...(box.current?.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea') ?? [])].filter((x) => !(x as HTMLButtonElement).disabled);
    box.current?.querySelector<HTMLElement>('.modal-actions button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close(false);
        return;
      }
      if (e.key !== 'Tab') return;
      const list = buttons();
      if (list.length === 0) return;
      const at = list.indexOf(document.activeElement as HTMLElement);
      const to = e.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : at < 0 || at === list.length - 1 ? 0 : at + 1;
      e.preventDefault();
      list[to].focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (before && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [req]);
  const node = req ? (
    <div class="modal-backdrop" onClick={(e) => e.target === e.currentTarget && close(false)}>
      <div ref={box} class="modal" role="alertdialog" aria-modal="true" aria-labelledby="modal-title" aria-describedby={req.body ? 'modal-body' : undefined}>
        <h2 id="modal-title" class="modal-title">
          {req.title}
        </h2>
        {req.body && <div class="modal-body" id="modal-body">{req.body}</div>}
        <div class="modal-actions">
          <button type="button" class="btn btn-lg btn-outline" onClick={() => close(false)}>
            {req.cancel ?? '取消'}
          </button>
          <button type="button" class={`btn btn-lg ${req.tone === 'danger' ? 'btn-danger-solid' : 'btn-accent'}`} onClick={() => close(true)}>
            {req.ok}
          </button>
        </div>
      </div>
    </div>
  ) : null;
  return { ask, node, open: req !== null };
}
