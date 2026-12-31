// 現在播放的歌：專輯封面、歌名、歌手。後台和大螢幕（開場前、中場、散場）共用。
// 封面照 Spotify 的規範：整張放、不裁切、不疊字、不做動畫，旁邊要有 Spotify 的標誌。
import { useEffect, useState } from 'preact/hooks';
import type { Song } from '../../shared/music.ts';
import { rpc } from '../api.ts';

const ASK_MS = 2000;
/** 換歌、網路閃一下的時候先留著上一首，不讓版面跳來跳去 */
const KEEP_MS = 6000;

/** 大螢幕用：on 的時候每兩秒問一次現在播什麼。封面先載好才換上去 */
export function useNowPlaying(on: boolean): Song | null {
  const [song, setSong] = useState<Song | null>(null);
  useEffect(() => {
    if (!on || import.meta.env.MODE === 'demo') return setSong(null);
    let stopped = false;
    let shown = '';
    let seen = 0;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const r = await rpc<{ song: Song | null }>('lab_now_playing').catch(() => null);
      if (stopped) return;
      const next = r?.song ?? null;
      if (next) {
        seen = Date.now();
        const key = JSON.stringify(next);
        if (key !== shown) {
          const ok = !next.cover || (await loaded(next.cover));
          if (stopped) return;
          shown = key;
          setSong(ok ? next : { ...next, cover: undefined });
        }
      } else if (shown && Date.now() - seen > KEEP_MS) {
        shown = '';
        setSong(null);
      }
      timer = setTimeout(ask, ASK_MS);
    };
    void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [on]);
  return on ? song : null;
}

/** 圖載得下來嗎。太慢就先不等 */
function loaded(src: string): Promise<boolean> {
  return new Promise((done) => {
    const img = new Image();
    img.onload = () => done(true);
    img.onerror = () => done(false);
    setTimeout(() => done(false), 5000);
    img.src = src;
  });
}

/** 大螢幕上的那一小塊 */
export function SongCard({ song }: { song: Song }) {
  return (
    <section class="song" aria-label="現在播放">
      {song.cover && <img class="song-cover" src={song.cover} alt={song.album ? `專輯封面：${song.album}` : '專輯封面'} decoding="async" />}
      <div class="song-text">
        <strong class="song-title">{song.title}</strong>
        {song.artist && <span class="song-artist">{song.artist}</span>}
        <SpotifyMark class="song-mark" />
      </div>
    </section>
  );
}

/** 後台的封面。載不下來就放音符，換歌時再試一次 */
export function Cover({ song, link }: { song: Pick<Song, 'cover' | 'album'> | null; link?: string }) {
  const [bad, setBad] = useState<string | null>(null);
  const src = song?.cover && song.cover !== bad ? song.cover : null;
  // 換歌時舊的封面不要留在新的歌名旁邊
  const img = src && <img key={src} src={src} alt={song?.album ? `專輯封面：${song.album}` : '專輯封面'} width={300} height={300} decoding="async" onError={() => setBad(src)} />;
  if (img && link) {
    return (
      <a class="mus-cover" href={link} target="_blank" rel="noreferrer" aria-label="在 Spotify 打開這首歌">
        {img}
      </a>
    );
  }
  return (
    <span class="mus-cover">
      {img || (
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
          <path d="M9 4h11v12.5h-.1A3 3 0 1 1 17 13.6V8h-5v10.5h-.1A3 3 0 1 1 9 15.6z" />
        </svg>
      )}
    </span>
  );
}

/** Spotify 的標誌（Simple Icons，CC0）。旁邊放得下時才用文字標誌，這裡都只放圖示 */
export function SpotifyMark({ class: name }: { class?: string }) {
  return (
    <svg class={name} viewBox="0 0 24 24" role="img" aria-label="Spotify" fill="currentColor">
      <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" />
    </svg>
  );
}
