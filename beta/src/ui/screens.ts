// 場控台和 LED 牆、電視的視窗在同一台電腦的同一個瀏覽器裡：選了什麼存在 localStorage，視窗馬上收到。
import { useEffect, useState } from 'preact/hooks';
import { SCREENS, SHOWS, type ScreenId, type Show } from '../../shared/screens.ts';
import { storageGet, storageSet } from '../api.ts';

const KEY = (id: ScreenId) => `lab.show.${id}`;
/** 同一個視窗裡改的不會有 storage 事件，另外通知 */
const EVENT = 'lab-show';

function read(id: ScreenId): Show {
  const v = storageGet(KEY(id));
  return SHOWS.find((s) => s === v) ?? 'auto';
}

export function useShow(id: ScreenId): [Show, (next: Show) => void] {
  const [show, setShow] = useState<Show>(() => read(id));
  useEffect(() => {
    const on = () => setShow(read(id));
    on();
    window.addEventListener('storage', on);
    window.addEventListener(EVENT, on);
    return () => {
      window.removeEventListener('storage', on);
      window.removeEventListener(EVENT, on);
    };
  }, [id]);
  return [
    show,
    (next) => {
      storageSet(KEY(id), next === 'auto' ? null : next);
      window.dispatchEvent(new Event(EVENT));
    },
  ];
}

// 視窗開著的時候一直握著一個鎖，關掉就自動放開：不用計時器，視窗被蓋住時也準
const LOCK = (id: ScreenId) => `lab-screen-${id}`;

/** LED 牆、電視的視窗用：告訴場控台「開著」 */
export function useOpenMark(id: ScreenId) {
  useEffect(() => {
    if (!navigator.locks) return;
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    navigator.locks.request(LOCK(id), { mode: 'shared' }, () => held).catch(() => undefined);
    return () => release();
  }, [id]);
}

/** 場控台用：哪幾個視窗開著。瀏覽器太舊、問不到時是 null */
export function useOpenScreens(): Record<ScreenId, boolean> | null {
  const [open, setOpen] = useState<Record<ScreenId, boolean> | null>(null);
  useEffect(() => {
    if (!navigator.locks?.query) return;
    let stopped = false;
    const ask = () =>
      navigator.locks.query().then(
        (q) => {
          const names = new Set(q.held?.map((l) => l.name));
          if (!stopped) setOpen(Object.fromEntries(SCREENS.map((id) => [id, names.has(LOCK(id))])) as Record<ScreenId, boolean>);
        },
        () => undefined,
      );
    void ask();
    const timer = setInterval(ask, 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);
  return open;
}
