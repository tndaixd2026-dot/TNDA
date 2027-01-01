// 中場休息投到電視（大螢幕網址加 ?tv）：3D 場景在上面自動播放，下面是原有的中場倒數。
// 場景存在資料庫（後台「3D 預演」換新版時一起更新），用沙盒 iframe 打開；開不起來就留在原本的中場畫面。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { withGlobals } from '../../shared/bundle.ts';
import type { Song } from '../../shared/music.ts';
import { pageGlobals, type PlacementCodes, type PlacementWorks } from '../../shared/placement.ts';
import { longCountdown } from '../../shared/score.ts';
import { rpc } from '../api.ts';
import { Logo } from './common.tsx';
import { SongCard } from './NowPlaying.tsx';

interface PageData {
  updatedAt: number | null;
  html: string | null;
  /** 各組填好的道具擺位和作品名稱 */
  picks?: PlacementCodes;
  works?: PlacementWorks;
}

/** 多久沒有畫出第一格就當作開不起來 */
const PATIENCE_MS = 30_000;

export interface BreakInfo {
  /** 「15:00 跨域開始」 */
  line: string;
  /** 還有多久；時間到了或太久以後是 null */
  leftMs: number | null;
  /** 下一場第一組的組名 */
  first: string;
}

/** 電視一打開就先把場景抓下來：中場開始時才不用等網路。version 變了就重抓；各組的擺位和作品名稱用當時的那一份 */
export function useTvPage(version: number | null): string | null {
  const [page, setPage] = useState<PageData | null>(null);
  useEffect(() => {
    if (version === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () =>
      rpc<PageData>('lab_tv_page').then(
        (r) => !stopped && setPage(r),
        () => {
          if (!stopped) timer = setTimeout(load, 5000);
        },
      );
    void load();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [version]);
  const html = useMemo(() => (page?.html ? withGlobals(page.html, pageGlobals(page)) : null), [page]);
  return version === null ? null : html;
}

export function TvBreak({ html, info, song, connected, ready, onReady }: { html: string; info: BreakInfo; song: Song | null; connected: boolean; ready: boolean; onReady: (ok: boolean) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const done = useRef(onReady);
  done.current = onReady;

  useEffect(() => {
    const next = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    setUrl(next);
    const late = setTimeout(() => done.current(false), PATIENCE_MS);
    const on = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const type = (e.data as { type?: unknown } | null)?.type;
      if (type !== 'tv-ready' && type !== 'tv-failed') return;
      clearTimeout(late);
      done.current(type === 'tv-ready');
    };
    window.addEventListener('message', on);
    return () => {
      clearTimeout(late);
      window.removeEventListener('message', on);
      URL.revokeObjectURL(next);
    };
  }, [html]);

  // 每秒把倒數傳進場景，場內的 LED 牆才會跟著走
  const { line, leftMs, first } = info;
  const second = wholeSecond(leftMs);
  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ type: 'break', left: second === null ? null : second * 1000, line, first }, '*');
  }, [second, line, first, ready]);

  return (
    <main class={`tvb${ready ? ' on' : ''}`} aria-hidden={ready ? undefined : true}>
      {url && <iframe ref={frame} class="tvb-scene" src={`${url}#tv`} title="現場的 3D 場景" sandbox="allow-scripts" tabIndex={-1} />}
      <BreakBar info={info} song={song} connected={connected} />
    </main>
  );
}

const wholeSecond = (leftMs: number | null) => (leftMs === null ? null : Math.ceil(leftMs / 1000));

/** 中場休息的倒數：電視放在 3D 場景下面，LED 牆放在主視覺下面 */
export function BreakBar({ info, song, connected }: { info: BreakInfo; song: Song | null; connected: boolean }) {
  const second = wholeSecond(info.leftMs);
  return (
    <InfoBar title="中場休息" line={info.line} song={song} connected={connected}>
      {second !== null && (
        <div class="tvb-left" role="timer" aria-live="off">
          <span class="tvb-label">還有</span>
          <span class="tvb-time">{longCountdown(second * 1000)}</span>
        </div>
      )}
    </InfoBar>
  );
}

/** 大螢幕最下面那一條：現在是什麼、現在播的歌 */
export function InfoBar({ title, line, song, connected, children }: { title: string; line?: string; song: Song | null; connected: boolean; children?: ComponentChildren }) {
  return (
    <div class="tvb-bar">
      <Logo tone="white" size={56} />
      <div class="tvb-text">
        <h1>{title}</h1>
        {line && <p>{line}</p>}
      </div>
      {!connected && <span class="screen-offline">重新連線中…</span>}
      {song && <SongCard song={song} />}
      {children}
    </div>
  );
}
