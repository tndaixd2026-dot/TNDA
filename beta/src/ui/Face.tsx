// 名牌上的像素大頭（52×52）。對應真人的名字，所以不在程式裡，登入後才從資料庫拿；沒有大頭的人用名牌上的破殼小雞。
import { useEffect, useState } from 'preact/hooks';
import type { PublicCourse } from '../../shared/types.ts';
import { ApiError, rpc } from '../api.ts';
import chick from '../assets/chick.png';

/** undefined＝還沒問到（先留空位，不要先閃一下小雞）；null＝沒有大頭 */
export type FaceSrc = string | null | undefined;

const RETRY_MS = 5_000;

/** 問到為止。key 變了就重新問；資料庫還沒有這個功能、登入失效就不再問 */
function useAsk<T>(key: string, ask: () => Promise<T>, none: T): T | undefined {
  const [got, setGot] = useState<{ key: string; value: T } | null>(null);
  useEffect(() => {
    if (!key) return;
    let on = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () =>
      ask().then(
        (value) => on && setGot({ key, value }),
        (err) => {
          if (!on) return;
          if (err instanceof ApiError && err.code !== 'network' && err.status < 500) setGot({ key, value: none });
          else timer = setTimeout(run, RETRY_MS);
        },
      );
    void run();
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [key]);
  return got && got.key === key ? got.value : undefined;
}

/** 登入的人自己的大頭 */
export function useFace(token: string): FaceSrc {
  return useAsk<string | null>(token, async () => (await rpc<{ face: string | null }>('lab_face', { token })).face, null);
}

/** 股神獎得主的大頭：大螢幕公布名字以後才問 */
export function useGodFaces(pc: PublicCourse): (name: string) => FaceSrc {
  const key = pc.godRevealed ? `${pc.course}:${pc.closedAt ?? ''}` : '';
  const faces = useAsk<Record<string, string>>(key, () => rpc('lab_god_faces'), {});
  return (name) => faces && (faces[name] ?? null);
}

/** 旁邊一定要寫名字，所以圖本身不唸 */
export function Face({ src, class: cls }: { src: FaceSrc; class?: string }) {
  return <span class={`face${cls ? ` ${cls}` : ''}`}>{src !== undefined && <img src={src ?? chick} alt="" width={52} height={52} />}</span>;
}
