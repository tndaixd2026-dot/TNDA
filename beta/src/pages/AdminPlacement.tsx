// 助教後台 ⑥ 道具擺位：各組填了沒、誰填的、作品名稱、放在哪裡，可以停止收件。填好的名稱和擺位會自動帶進 3D 預演、登入頁的模擬圖和電視的中場畫面。
import { useState } from 'preact/hooks';
import { lacksWork, placementText, type AdminPlacement, type AdminPlacementGroup, type PlacementSaved } from '../../shared/placement.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import { taipeiDateTime } from '../../shared/score.ts';
import { COURSE_IDS, COURSE_SHORT, courseLabel } from '../../shared/types.ts';
import { rpc } from '../api.ts';
import { PlaceList } from './Placement.tsx';
import type { AdminCtx } from './AdminLive.tsx';
import { openRehearsal } from './AdminRehearsal.tsx';
import { CopyIcon, PollNote, openUrlText, shortGroup, useCopy, usePoll } from './AdminScores.tsx';

export function PlacementTab({ ctx }: { ctx: AdminCtx }) {
  const { pw, notify } = ctx;
  const poll = usePoll<AdminPlacement>(ctx, 'lab_admin_placement', 5000);
  const copy = useCopy(notify);
  const [busy, setBusy] = useState(false);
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

  async function toggle() {
    setBusy(true);
    try {
      const next = await rpc<AdminPlacement>('lab_admin_placement_open', { pw, on_off: !data!.open });
      poll.setData(next);
      notify(next.open ? '開始收了，學生可以填、可以改' : '停止收件了，學生只能看');
    } catch (err) {
      notify((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const byCourse = (groups: AdminPlacementGroup[]) =>
    COURSE_IDS.map((c) => ({ c, list: groups.filter((g) => g.course === c) }))
      .filter((x) => x.list.length > 0)
      .map((x) => `${COURSE_SHORT[x.c]}：${x.list.map((g) => shortGroup(g.group)).join('、')}`);
  const todoText = () =>
    [
      ...(todo.length > 0 ? [`作品名稱和道具擺位還沒填的組（${todo.length} 組）`, ...byCourse(todo)] : []),
      ...(noName.length > 0 ? [`道具填好了，還沒寫作品名稱（${noName.length} 組）`, ...byCourse(noName)] : []),
      `一組派一個人，${openUrlText()}登入後選「道具」就能填`,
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
            {data.open ? '收件中，同組的人都可以改' : '已經停止收件，學生只能看。要改就先重新開放，請那一組改'}
          </p>
        </div>
        <div class="apl-actions">
          {data.open && todo.length + noName.length > 0 && (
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
          <button type="button" class="btn ads-btn" disabled={busy} onClick={() => void toggle()}>
            {data.open ? '停止收件' : '重新開放'}
          </button>
        </div>
      </section>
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
