// 場控台和 LED 牆、電視的視窗在同一台電腦的同一個瀏覽器裡：選了什麼存在 localStorage，視窗馬上收到。
import { useEffect, useState } from 'preact/hooks';
import { guidePage, guideStale, packGuide } from '../../shared/guide.ts';
import { musicMoment } from '../../shared/music.ts';
import { packShow, readShow, SCREENS, type ScreenId, type Show, type StageMode } from '../../shared/screens.ts';
import type { PublicState } from '../../shared/types.ts';
import { storageGet, storageSet } from '../api.ts';

const KEY = (id: ScreenId) => `lab.show.${id}`;
/** 同一個視窗裡改的不會有 storage 事件，另外通知 */
const EVENT = 'lab-show';

const today = () => new Date().toDateString();

/** 存在這台電腦的一個值，別的視窗改了也會馬上跟著變 */
function useStored(key: string): [string | null, (v: string | null) => void] {
  const [saved, setSaved] = useState(() => storageGet(key));
  useEffect(() => {
    const on = () => setSaved(storageGet(key));
    on();
    window.addEventListener('storage', on);
    window.addEventListener(EVENT, on);
    return () => {
      window.removeEventListener('storage', on);
      window.removeEventListener(EVENT, on);
    };
  }, [key]);
  return [
    saved,
    (v) => {
      storageSet(key, v);
      window.dispatchEvent(new Event(EVENT));
    },
  ];
}

/** stage：後台現在在哪一段（盤況、頒獎、總結），還沒連上時是 null */
export function useShow(id: ScreenId, stage: StageMode | null): [Show, (next: Show) => void] {
  const [saved, setSaved] = useStored(KEY(id));
  const show = readShow(saved, stage, today());
  const save = (next: Show) => setSaved(packShow(next, stage ?? 'market', today()));
  // 已經不算的就清掉：頒獎完切回盤況時，不會又跳回之前固定的畫面
  const old = saved !== null && stage !== null && show === 'auto';
  useEffect(() => {
    if (old) save('auto');
  }, [old]);
  return [show, save];
}

/** 投資畫面和投資說明的主視覺風格（styles/pixel.css）先放測試版，看過再開到正式版 */
export const BIG_STYLE = import.meta.env.MODE === 'final' ? '' : ' pixel';
/** 投資畫面下面那排小人物（Crowd.tsx）：也先放測試版。正式版要先有 lab_crowd */
export const CROWD = import.meta.env.MODE !== 'final';

const GUIDE_KEY = 'lab.guide';
/** 投資說明現在放第幾頁（0 起算，null＝沒有在放）、現在算哪一段。
 *  pick 是場控台選的，只影響這台電腦（shared/guide.ts）；undefined＝不選，照後台 */
export function useGuide(pub: PublicState | null): { page: number | null; mode: StageMode | null; pick: (page: number | null | undefined) => void } {
  const [saved, setSaved] = useStored(GUIDE_KEY);
  const page = pub && guidePage(saved, pub, Date.now());
  const old = saved !== null && pub !== null && guideStale(saved, pub, Date.now());
  useEffect(() => {
    if (old) setSaved(null);
  }, [old]);
  const mode = pub && (page !== null ? 'guide' : pub.stage.mode === 'guide' ? 'market' : pub.stage.mode);
  return { page, mode, pick: (p) => pub && setSaved(p === undefined ? null : packGuide(p, pub, Date.now())) };
}

/** 流程在哪一段。場控台在這台電腦上放投資說明時，這台電腦的音樂也要停 */
export const momentHere = (pub: PublicState, now: number) => (guidePage(storageGet(GUIDE_KEY), pub, Date.now()) !== null ? 'guide' : musicMoment(pub, now));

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
