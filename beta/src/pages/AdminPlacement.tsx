// 助教後台 ⑥ 道具擺位：各組填了沒、誰填的、作品名稱、放在哪裡，到截止時間自動停止收件，可以延長。填好的名稱和擺位會自動帶進 3D 預演、登入頁的模擬圖和電視的中場畫面。
import { useState } from 'preact/hooks';
import { lacksWork, placementText, type AdminPlacement, type AdminPlacementGroup, type PlacementSaved } from '../../shared/placement.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import { taipeiDateTime } from '../../shared/score.ts';
import { COURSE_IDS, COURSE_SHORT, courseLabel } from '../../shared/types.ts';
import { rpc } from '../api.ts';
import { DAY_MS, deadlineDay, fromLocalInput, MAX_TIME, shownTime, toLocalInput } from '../ui/deadline.ts';
import { PlaceList } from './Placement.tsx';
import type { AdminCtx } from './AdminLive.tsx';
import { openRehearsal } from './AdminRehearsal.tsx';
import { CopyIcon, PollNote, openUrlText, shortGroup, useCopy, usePoll } from './AdminScores.tsx';

export function PlacementTab({ ctx }: { ctx: AdminCtx }) {
  const { pw, notify } = ctx;
  const poll = usePoll<AdminPlacement>(ctx, 'lab_admin_placement', 5000);
  const copy = useCopy(notify);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const data = poll.data;
  if (!data) {
    return (
      <div class="apl">
        <PollNote poll={poll} />
      </div>
    );
  }
  const todo = data.groups.filter((g) => !g.saved);
  const done = data.groups.length - todo.length;
  const noName = data.groups.filter(lacksWork);
  const { open } = data;
  const over = data.closeAt !== null && data.now >= data.closeAt;

  async function run(fn: string, args: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      poll.setData(await rpc<AdminPlacement>(fn, { pw, ...args }));
      setEditing(false);
      notify(done);
    } catch (err) {
      notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const toggle = () => run('lab_admin_placement_open', { on_off: !open }, open ? '停止收件了，學生只能看' : '開始收了，學生可以填、可以改');
  const byCourse = (groups: AdminPlacementGroup[]) =>
    COURSE_IDS.map((c) => ({ c, list: groups.filter((g) => g.course === c) }))
      .filter((x) => x.list.length > 0)
      .map((x) => `${COURSE_SHORT[x.c]}：${x.list.map((g) => shortGroup(g.group)).join('、')}`);
  const todoText = () =>
    [
      ...(todo.length > 0 ? [`作品名稱和道具擺位還沒填的組（${todo.length} 組）`, ...byCourse(todo)] : []),
      ...(noName.length > 0 ? [`道具填好了，還沒寫作品名稱（${noName.length} 組）`, ...byCourse(noName)] : []),
      `一組派一個人，${openUrlText()}登入後選「道具」就能填${data.closeAt !== null ? `，${deadlineDay(data.closeAt)} 截止` : ''}`,
    ].join('\n');

  return (
    <div class="apl">
      <PollNote poll={poll} />
      <section class="apl-top">
        <div>
          <p class="apl-count">
            <strong>{done}</strong> / {data.groups.length} 組填好了
          </p>
          {noName.length > 0 && <p class="apl-noname">其中 {noName.length} 組還沒寫作品名稱</p>}
          <p class="apl-state" role="status">
            {open
              ? `收件中，${data.closeAt !== null ? `${deadlineDay(data.closeAt)} 截止` : '沒有設定截止時間'}`
              : over
                ? `已在 ${deadlineDay(data.closeAt!)} 截止，學生只能看。要讓他們補，就改截止時間`
                : '已經停止收件，學生只能看。要改就先重新開放，請那一組改'}
          </p>
        </div>
        <div class="apl-actions">
          {open && todo.length + noName.length > 0 && (
            <button type="button" class="btn ads-btn ads-ink" onClick={() => void copy.copy(todoText(), '已複製還沒填的組')}>
              <CopyIcon />
              複製還沒填的組
            </button>
          )}
          {done > 0 && (
            <button type="button" class="btn ads-btn" onClick={() => void copy.copy(placementText(data.groups), '已複製全部內容')}>
              <CopyIcon />
              複製全部內容
            </button>
          )}
          <button type="button" class={`btn ads-btn${over ? ' ads-ink' : ''}`} aria-expanded={editing} onClick={() => setEditing(!editing)}>
            {data.closeAt === null ? '設定截止時間' : '改截止時間'}
          </button>
          {!over && (
            <button type="button" class="btn ads-btn" disabled={busy} onClick={() => void toggle()}>
              {open ? '停止收件' : '重新開放'}
            </button>
          )}
        </div>
      </section>
      {editing && <CloseForm data={data} busy={busy} onSave={(until) => void run('lab_admin_placement_close', { until }, `學生可以填到 ${deadlineDay(until)}`)} />}
      {COURSE_IDS.map((c) => {
        const groups = data.groups.filter((g) => g.course === c);
        if (groups.length === 0) return null;
        return (
          <section key={c} class="apl-course" aria-labelledby={`apl-${c}`}>
            <h2 id={`apl-${c}`}>
              {courseLabel(c)}
              <span>
                {groups.filter((g) => g.saved).length} / {groups.length} 組
              </span>
            </h2>
            <ol class="apl-list">
              {groups.map((g) => (
                <Group key={g.group} g={g} />
              ))}
            </ol>
          </section>
        );
      })}
      {copy.node}
    </div>
  );
}

/** 改截止時間：所有組一起 */
function CloseForm({ data, busy, onSave }: { data: AdminPlacement; busy: boolean; onSave: (until: number) => void }) {
  // 已經過了：從現在開始算一天
  const plusDay = Math.max(data.closeAt ?? 0, Math.ceil(data.now / 60_000) * 60_000) + DAY_MS;
  const [value, setValue] = useState(() => toLocalInput(shownTime(plusDay)));
  const [error, setError] = useState<string | null>(null);
  function save(e: Event) {
    e.preventDefault();
    const t = fromLocalInput(value);
    if (!Number.isFinite(t) || t > MAX_TIME) return setError('請選日期和時間');
    if (t <= data.now) return setError(`要選還沒到的時間${data.open ? '。要現在就停，按「停止收件」' : ''}`);
    setError(null);
    onSave(t);
  }
  return (
    <form class="adp-panel" onSubmit={save} noValidate>
      <div class="adp-form">
        <button type="button" class="btn ads-btn ads-ink" disabled={busy} onClick={() => onSave(plusDay)}>
          延長一天
        </button>
        <label class="adj-field">
          <span>或選日期時間</span>
          <input class="text-input" type="datetime-local" value={value} aria-invalid={error !== null} onInput={(e) => setValue((e.target as HTMLInputElement).value)} />
        </label>
        <button type="submit" class="btn ads-btn" disabled={busy || !value}>
          改成這個時間
        </button>
      </div>
      {error && (
        <p class="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function Group({ g }: { g: AdminPlacementGroup }) {
  const { short, nick } = splitGroupLabel(g.group);
  const s = g.saved;
  // 第一筆就是現在這一份
  const older = g.log.slice(1);
  return (
    <li class={`apl-group${s ? '' : ' none'}`}>
      <div class="apl-who">
        <h3>
          {short} {nick}
        </h3>
        {s ? (
          <p>
            {s.by} {taipeiDateTime(s.at)}
          </p>
        ) : (
          <p>還沒有人填</p>
        )}
        {s && s.code !== null && g.stage && (
          <button type="button" class="link-btn" onClick={() => openRehearsal(`#set-${g.stage}-${s.code}`)}>
            在圖上看
          </button>
        )}
      </div>
      {s && <Content s={s} />}
      {older.length > 0 && (
        <details class="apl-log">
          <summary>改過 {older.length} 次，看之前的內容</summary>
          <ol>
            {older.map((l) => (
              <li key={l.at}>
                <p>
                  {l.by} {taipeiDateTime(l.at)}
                </p>
                <Content s={l} />
              </li>
            ))}
          </ol>
        </details>
      )}
    </li>
  );
}

function Content({ s }: { s: PlacementSaved }) {
  return (
    <dl class="apl-content">
      <div>
        <dt>作品名稱</dt>
        <dd class={s.work ? 'apl-work' : 'apl-work none'}>{s.work || '還沒寫'}</dd>
      </div>
      <div>
        <dt>放在哪裡{s.code === null && '（用文字寫的，圖上不會更新）'}</dt>
        <dd>
          <PlaceList form={s} />
        </dd>
      </div>
      <div>
        <dt>自己帶的道具</dt>
        <dd>{s.own || '沒有'}</dd>
      </div>
      {s.note && (
        <div>
          <dt>補充</dt>
          <dd>{s.note}</dd>
        </div>
      )}
    </dl>
  );
}
