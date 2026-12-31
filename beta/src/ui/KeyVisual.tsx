// 主視覺（LED 牆，2:1）。檔案是設計原檔轉的：文字已經轉成外框（俐方體 11 號，SIL OFL 1.1），沒裝字型的電腦也一樣。
import art from '../assets/key-visual.svg';
import { BreakBar, type BreakInfo } from './TvBreak.tsx';

const ALT = '這個殼以！TNDA 115-1 期末提報，2027.01.14 週四 13:00 到 18:00，TAIC 夢想方舟';

/** rest：中場休息，下面多一條倒數 */
export function KeyVisual({ rest, connected }: { rest?: BreakInfo; connected: boolean }) {
  return (
    <main class="kv">
      <img class="kv-art" src={art} alt={ALT} decoding="sync" />
      {rest && <BreakBar info={rest} connected={connected} />}
    </main>
  );
}
