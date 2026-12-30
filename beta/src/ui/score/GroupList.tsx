// 所有組，照上台順序。寬螢幕是左邊的直欄，1024px 以下是上方可以橫滑的一排。
import { Fragment } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { splitGroupLabel } from '../../../shared/roster.ts';
import { CRITERIA, slotOf, taipeiTime, type EventInfo } from '../../../shared/score.ts';
import { COURSE_IDS, type CourseId } from '../../../shared/types.ts';
import { Icon, PartIcon } from './icons.tsx';

export const COURSE_NAME: Record<CourseId, string> = { wed: '週三 VSAI', thu: '週四 跨域' };

export interface Pick {
  course: CourseId;
  group: string;
}
export const samePick = (a: Pick | null, b: Pick | null) => !!a && !!b && a.course === b.course && a.group === b.group;

interface Props {
  event: EventInfo;
  cur: Pick;
  live: Record<CourseId, string | null>;
  judging: Record<CourseId, boolean>;
  /** 還有幾項沒評 */
  missing: (course: CourseId, group: string) => number;
  onPick: (p: Pick) => void;
}

export function GroupList({ event, cur, live, judging, missing, onPick }: Props) {
  const nav = useRef<HTMLElement>(null);
  // 目前那組自動捲到看得到的地方（只捲這一排，不捲整頁）
  useEffect(() => {
    const show = () => {
      const el = nav.current;
      const b = el?.querySelector<HTMLElement>('[aria-current="true"]');
      if (!el || !b) return;
      if (el.scrollWidth > el.clientWidth) el.scrollLeft = b.offsetLeft - (el.clientWidth - b.offsetWidth) / 2;
      if (el.scrollHeight > el.clientHeight + 4) el.scrollTop = b.offsetTop - (el.clientHeight - b.offsetHeight) / 2;
    };
    show();
    window.addEventListener('resize', show);
    return () => window.removeEventListener('resize', show);
  }, [cur.course, cur.group, event.orders.wed.length, event.orders.thu.length]);

  return (
    <nav class="mx-list" aria-label="各組，照上台順序" ref={nav}>
      {COURSE_IDS.map((course) => (
        <Fragment key={course}>
          {course === 'thu' && event.orders.wed.length > 0 && (
            <div class="mx-break">
              <Icon name="clock" size={20} />
              <span>
                {event.breakAt !== null && <b>{taipeiTime(event.breakAt)}</b>} 中場休息
              </span>
            </div>
          )}
          <div class="mx-cap">
            <b>{COURSE_NAME[course]}</b>
            {!judging[course] && <span>這堂不用評</span>}
          </div>
          {event.orders[course].map((group) => {
            const on = course === cur.course && group === cur.group;
            const isLive = live[course] === group;
            const left = missing(course, group);
            const slot = slotOf(event, course, group);
            const { short, nick } = splitGroupLabel(group);
            const done = judging[course] && left === 0;
            const part = judging[course] && left > 0 && left < CRITERIA.length;
            const status = !judging[course] ? (isLive ? '正在台上' : '') : done ? '評完了' : part ? `差 ${left} 項` : isLive ? '正在台上' : '還沒評';
            return (
              <button
                key={group}
                type="button"
                class={`mx-item${isLive ? ' is-live' : ''}${judging[course] ? '' : ' is-off'}`}
                aria-current={on ? 'true' : undefined}
                onClick={() => onPick({ course, group })}
              >
                {isLive ? <Icon name="mic" size={20} /> : done ? <Icon name="check" size={20} stroke={3.5} /> : part ? <PartIcon done={CRITERIA.length - left} /> : <Icon name="clock" size={20} />}
                <span class="mx-item-text">
                  <span class="mx-item-name">
                    {nick && <small>{short}</small>}
                    {nick || short}
                  </span>
                  <span class="mx-item-status">
                    {slot && <span class="mx-item-time">{taipeiTime(slot.from)}</span>}
                    <span>{status}</span>
                    {isLive && status !== '正在台上' && <span class="mx-sr">正在台上</span>}
                  </span>
                </span>
              </button>
            );
          })}
        </Fragment>
      ))}
    </nav>
  );
}
