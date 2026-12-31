// 主視覺（LED 牆，2:1）。檔案是設計原檔轉的：文字已經轉成外框（俐方體 11 號，SIL OFL 1.1），沒裝字型的電腦也一樣。
import type { Song } from '../../shared/music.ts';
import art from '../assets/key-visual.svg';
import { BreakBar, InfoBar, type BreakInfo } from './TvBreak.tsx';

const ALT = '這個殼以！TNDA 115-1 期末提報，2027.01.14 週四 13:00 到 18:00，TAIC 夢想方舟';

/**
 * 下面那一條：中場休息（rest）有倒數，散場、開場前（say）只有一句話，都可以放現在播的歌。
 * 都沒有的時候整面都是主視覺
 */
export function KeyVisual({ rest, say, song, connected }: { rest?: BreakInfo; say?: { title: string; line?: string } | null; song: Song | null; connected: boolean }) {
  return (
    <main class="kv">
      <img class="kv-art" src={art} alt={ALT} decoding="sync" />
      {rest ? <BreakBar info={rest} song={song} connected={connected} /> : say && <InfoBar title={say.title} line={say.line} song={song} connected={connected} />}
    </main>
  );
}
