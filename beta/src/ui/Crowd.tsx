// 投資畫面下面那排小人物（規則在 shared/crowd.ts）：名牌上的大頭，沒有大頭的是破殼小雞。不寫名字。
// 開盤中跳起來時底色是投給哪一組，旁邊跳出金額；暗盤只跳出「？」，不說投哪一組、多少錢。
import { useEffect, useRef, useState } from 'preact/hooks';
import { crowdRows, facesSeen, nextCrowd, type CrowdPerson, type CrowdState } from '../../shared/crowd.ts';
import { wan } from '../../shared/format.ts';
import type { PublicCourse } from '../../shared/types.ts';
import { ApiError, rpc } from '../api.ts';
import chick from '../assets/chick.png';
import { groupIndexMap, seriesColor } from './common.tsx';

const RETRY_MS = 2_000;

/** 盤況一變（version）就問一次。問不到不影響走勢和排行，過一下再問；資料庫還沒有這個功能就不再問 */
function useCrowd(course: string, version: number): CrowdState | null {
  const [crowd, setCrowd] = useState<CrowdState | null>(null);
  const seen = useRef(0);
  const sent = useRef(0);
  const applied = useRef(0);
  const off = useRef(false);
  useEffect(() => {
    let on = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      if (off.current) return;
      const id = ++sent.current;
      try {
        const { people } = await rpc<{ people: CrowdPerson[] }>('lab_crowd', { course, seen: seen.current });
        // 晚到的舊回應不要
        if (id < applied.current) return;
        applied.current = id;
        setCrowd((prev) => {
          const next = nextCrowd(prev, people, Date.now());
          seen.current = facesSeen(next.people);
          return next;
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) off.current = true;
        else if (on) timer = setTimeout(run, RETRY_MS);
      }
    };
    void run();
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [course, version]);
  return crowd;
}

export function Crowd({ pc, version }: { pc: PublicCourse; version: number }) {
  const crowd = useCrowd(pc.course, version);
  if (!crowd?.people.length) return null;
  const idx = groupIndexMap(pc);
  const { cols, back, front } = crowdRows(crowd.people);
  const row = (people: CrowdPerson[]) => (
    <div>
      {people.map(({ n, face }) => {
        const act = crowd.acts.get(n);
        const color = act?.group === undefined ? undefined : seriesColor(idx.get(act.group) ?? 0);
        return (
          <span key={n} style={color && { '--bet': color }}>
            <img key={act?.bet} src={face ?? chick} alt="" class={act ? 'hop' : undefined} />
            {act?.pop && (
              <i key={act.bet} class={color ? undefined : 'hid'}>
                {act.amount === undefined ? '？' : `+${wan(act.amount)}`}
              </i>
            )}
          </span>
        );
      })}
    </div>
  );
  return (
    <footer class="crowd" style={{ '--cols': cols }} aria-hidden="true">
      {row(back)}
      {row(front)}
    </footer>
  );
}
