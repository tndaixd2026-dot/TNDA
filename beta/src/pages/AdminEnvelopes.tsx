// 當天現場的「得獎信封」：封盤後馬上看得到每個信封要放誰，放好一個按一個。
// 平常收起來：旁邊可能有學生，得獎組不要一直開在螢幕上。
import { COURSE_SHORT, envelopeState, type AdminOverview, type CourseId } from '../../shared/types.ts';
import { EnvelopeList, envelopesDone, neededEnvelopes } from '../ui/EnvelopeList.tsx';
import type { AdminCtx } from './AdminLive.tsx';
import { goAdminTab } from './AdminScores.tsx';

const envelopesOf = (ov: AdminOverview, c: CourseId) => neededEnvelopes(ov.courses[c].envelopes);
/** 還沒放好、放錯的有幾個（只算已經封盤的場次） */
export const envelopesLeft = (ov: AdminOverview, courses: CourseId[]): number =>
  courses.reduce((n, c) => n + envelopesOf(ov, c).length - envelopesDone(envelopesOf(ov, c)), 0);

export function EnvelopePanel({ ctx, courses }: { ctx: AdminCtx; courses: CourseId[] }) {
  const { ov } = ctx;
  const closed = courses.filter((c) => ov.courses[c].envelopes.length > 0);
  if (closed.length === 0 || closed.every((c) => ov.courses[c].godRevealed)) return null;
  const changed = closed.some((c) => envelopesOf(ov, c).some((e) => envelopeState(e) === 'changed'));
  return (
    <details class="envp">
      <summary>
        <span class="live-h">得獎信封</span>
        {closed.map((c) => (
          <span key={c} class="envp-count">
            {COURSE_SHORT[c]} {envelopesDone(envelopesOf(ov, c))} / {envelopesOf(ov, c).length} 放好了
          </span>
        ))}
        {changed && <strong class="envp-warn">得獎組換了，要重放</strong>}
      </summary>
      <p class="ads-text">下面會看到得獎組。把卡片放進信封，放好一個按一個。業師在台上唸完，大螢幕和手機才公布</p>
      {closed.map((c) => (
        <EnvelopeList
          key={c}
          c={c}
          list={envelopesOf(ov, c)}
          busy={() => ctx.busy}
          onPack={(course, award, winners, done) => void ctx.act('lab_admin_envelope', { course, award, winners }, done)}
          onConfirm={() => goAdminTab('scores')}
        />
      ))}
    </details>
  );
}
