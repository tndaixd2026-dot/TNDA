// 所有組，照上台順序。1024px 起是左邊的直欄，更窄是上方可以橫滑的一排。
import { Fragment } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { splitGroupLabel } from '../../../shared/roster.ts';
import { CRITERIA, slotOf, taipeiTime, type EventInfo } from '../../../shared/score.ts';
import { COURSE_IDS, courseLabel, type CourseId } from '../../../shared/types.ts';
import { Icon, PartIcon } from './icons.tsx';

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
  /** 封盤了，不能再改 */
  locked: Record<CourseId, boolean>;
  /** 封盤後助教又開放 */
  reopened: Record<CourseId, boolean>;
  /** 還有幾項沒評 */
  missing: (course: CourseId, group: string) => number;
  onPick: (p: Pick) => void;
}

export function GroupList({ event, cur, live, judging, locked, reopened, missing, onPick }: Props) {
  const nav = useRef<HTMLElement>(null);
  /** 把這一格捲到這一排的中間（只捲這一排，不捲整頁） */
  function reveal(b: HTMLElement | null | undefined) {
    const el = nav.current;
    if (!el || !b) return;
    if (el.scrollWidth > el.clientWidth) el.scrollLeft = b.offsetLeft - (el.clientWidth - b.offsetWidth) / 2;
    if (el.scrollHeight > el.clientHeight + 4) el.scrollTop = b.offsetTop - (el.clientHeight - b.offsetHeight) / 2;
  }
  // 目前那組自動捲到看得到的地方
  useEffect(() => {
    const show = () => reveal(nav.current?.querySelector<HTMLElement>('[aria-current="true"]'));
    show();
    window.addEventListener('resize', show);
    return () => window.removeEventListener('resize', show);
  }, [cur.course, cur.group, event.orders.wed.length, event.orders.thu.length]);

  return (
    <nav
      class="mx-list"
      aria-label="各組，照上台順序"
      ref={nav}
      // 用 Tab 走到的那一格也要看得到（滑鼠按的不捲，不然按到一半會跑掉）
      onKeyUp={(e) => e.key === 'Tab' && reveal((e.target as HTMLElement).closest<HTMLElement>('.mx-item'))}
    >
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
            <b>{courseLabel(course)}</b>
            {!judging[course] ? (
              <span>這堂不用評</span>
            ) : reopened[course] ? (
              <span class="mx-cap-open">
                <Icon name="unlock" size={16} />
                可以改
              </span>
            ) : null}
          </div>
          {event.orders[course].map((group) => {
            const on = course === cur.course && group === cur.group;
            const isLive = live[course] === group;
            const left = missing(course, group);
            const slot = slotOf(event, course, group);
            const { short, nick } = splitGroupLabel(group);
            const done = judging[course] && left === 0;
            const part = judging[course] && left > 0 && left < CRITERIA.length;
            const status = !judging[course] ? (isLive ? '正在台上' : '') : done ? '評完了' : part ? `差 ${left} 項` : isLive ? '正在台上' : locked[course] ? '沒評到' : '還沒評';
            return (
              <button
                key={group}
                type="button"
                class={`mx-item${isLive ? ' is-live' : ''}${judging[course] ? '' : ' is-off'}`}
                aria-current={on ? 'true' : undefined}
                onClick={() => onPick({ course, group })}
              >
                {isLive ? (
                  <Icon name="mic" size={20} />
                ) : done ? (
                  <Icon name="check" size={20} stroke={3.5} />
                ) : part ? (
                  <PartIcon done={CRITERIA.length - left} />
                ) : (
                  <Icon name={judging[course] && locked[course] ? 'alert' : 'clock'} size={20} />
                )}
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
