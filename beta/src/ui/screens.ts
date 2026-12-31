// 場控台和 LED 牆、電視的視窗在同一台電腦的同一個瀏覽器裡：選了什麼存在 localStorage，視窗馬上收到。
import { useEffect, useState } from 'preact/hooks';
import { packShow, readShow, SCREENS, type ScreenId, type Show, type StageMode } from '../../shared/screens.ts';
import { storageGet, storageSet } from '../api.ts';

const KEY = (id: ScreenId) => `lab.show.${id}`;
/** 同一個視窗裡改的不會有 storage 事件，另外通知 */
const EVENT = 'lab-show';

const today = () => new Date().toDateString();

/** stage：後台現在在哪一段（盤況、頒獎、總結），還沒連上時是 null */
export function useShow(id: ScreenId, stage: StageMode | null): [Show, (next: Show) => void] {
  const [saved, setSaved] = useState(() => storageGet(KEY(id)));
  useEffect(() => {
    const on = () => setSaved(storageGet(KEY(id)));
    on();
    window.addEventListener('storage', on);
    window.addEventListener(EVENT, on);
    return () => {
      window.removeEventListener('storage', on);
      window.removeEventListener(EVENT, on);
    };
  }, [id]);
  const show = readShow(saved, stage, today());
  const save = (next: Show) => {
    storageSet(KEY(id), packShow(next, stage ?? 'market', today()));
    window.dispatchEvent(new Event(EVENT));
  };
  // 已經不算的就清掉：頒獎完切回盤況時，不會又跳回之前固定的畫面
  const old = saved !== null && stage !== null && show === 'auto';
  useEffect(() => {
    if (old) save('auto');
  }, [old]);
  return [show, save];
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

type OpenScreens = Record<ScreenId, boolean>;

/** 哪幾個視窗現在開著。瀏覽器太舊、問不到時是 null */
export async function openScreens(): Promise<OpenScreens | null> {
  if (!navigator.locks?.query) return null;
  const q = await navigator.locks.query().catch(() => null);
  if (!q) return null;
  const names = new Set(q.held?.map((l) => l.name));
  return Object.fromEntries(SCREENS.map((id) => [id, names.has(LOCK(id))])) as OpenScreens;
}

/** 場控台用：一直看著哪幾個視窗開著 */
export function useOpenScreens(): OpenScreens | null {
  const [open, setOpen] = useState<OpenScreens | null>(null);
  useEffect(() => {
    let stopped = false;
    const ask = () => openScreens().then((now) => !stopped && now && setOpen(now));
    void ask();
    const timer = setInterval(ask, 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, []);
  return open;
}
