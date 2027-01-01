// 一場的得獎信封：每個獎要放誰、放好了沒。後台（AdminEnvelopes.tsx）和負責放卡片的助理（Keeper.tsx）用同一份。
import { useRef } from 'preact/hooks';
import { cardLines } from '../../shared/envelope.ts';
import { AWARD_LABEL, COURSE_SHORT, courseLabel, envelopeState, type AwardId, type CourseId, type Envelope } from '../../shared/types.ts';

/** 沒有人投資就沒有股神，不用準備那一個信封 */
export const neededEnvelopes = (list: Envelope[]): Envelope[] => list.filter((e) => e.award !== 'stockgod' || envelopeState(e) !== 'none');
export const envelopesDone = (list: Envelope[]): number => list.filter((e) => envelopeState(e) === 'done').length;

/** winners＝畫面上看到的得獎名單；null＝還沒放。done：給畫面上的提示用 */
export type Pack = (course: CourseId, award: AwardId, winners: string[] | null, done: string) => void;

/** 剛放好的，多久以後才能按一下改回還沒放：連按兩下不會把剛放好的取消掉 */
const UNDO_MS = 2000;

export function EnvelopeList({ c, list, busy, onPack, onConfirm }: { c: CourseId; list: Envelope[]; /** 這一個信封正在存 */ busy: (award: AwardId) => boolean; onPack: Pack; /** 後台才有：去確認天使投資獎的得獎組 */ onConfirm?: () => void }) {
  return (
    <section class="envp-course" aria-label={`${courseLabel(c)}的信封`}>
      <h3>{courseLabel(c)}</h3>
      <ul>
        {list.map((e) => (
          <Row key={e.award} c={c} e={e} busy={busy(e.award)} onPack={onPack} onConfirm={onConfirm} />
        ))}
      </ul>
    </section>
  );
}

function Row({ c, e, busy, onPack, onConfirm }: { c: CourseId; e: Envelope; busy: boolean; onPack: Pack; onConfirm?: () => void }) {
  const state = envelopeState(e);
  const name = AWARD_LABEL[e.award];
  const lines = cardLines(c, e);
  const since = useRef({ state, at: 0 });
  if (since.current.state !== state) since.current = { state, at: Date.now() };
  // 存的時候按鈕只是不收，不用 disabled：鍵盤的焦點才會留在按鈕上
  const pack = (winners: string[] | null, done: string) => {
    if (!busy) onPack(c, e.award, winners, `${COURSE_SHORT[c]} ${name}：${done}`);
  };
  const undo = () => {
    if (Date.now() - since.current.at >= UNDO_MS) pack(null, '改回還沒放');
  };
  return (
    <li class={`envp-row envp-${state}`}>
      <span class="envp-award">{name}</span>
      <span class="envp-who">
        {lines.length > 0 ? lines.map((t) => <strong key={t}>{t}</strong>) : <strong>{onConfirm ? '還沒確認得獎組' : '等後台確認得獎組'}</strong>}
        {lines.length > 1 && <span>同分，每一行放一張</span>}
        {state === 'changed' && (
          <span class="envp-warn">
            信封裡放的是{cardLines(c, { award: e.award, winners: e.packed! }).join('、')}，{lines.length > 0 ? '要換掉' : '先拿出來'}
          </span>
        )}
      </span>
      {state === 'none' ? (
        onConfirm && (
          <button type="button" class="btn ads-btn" onClick={onConfirm}>
            去確認
          </button>
        )
      ) : state === 'done' ? (
        <button type="button" class="btn ads-btn envp-ok" aria-pressed="true" aria-disabled={busy} aria-label={`${name}放好了，按一下改回還沒放`} onClick={undo}>
          ✓ 放好了
        </button>
      ) : lines.length > 0 ? (
        <button type="button" class="btn ads-btn ads-ink" aria-disabled={busy} aria-label={`${name}：${state === 'changed' ? '換好了' : '放好了'}`} onClick={() => pack(e.winners, '信封放好了')}>
          {state === 'changed' ? '換好了' : '放好了'}
        </button>
      ) : (
        <button type="button" class="btn ads-btn ads-ink" aria-disabled={busy} aria-label={`${name}：拿出來了`} onClick={() => pack(null, '卡片拿出來了')}>
          拿出來了
        </button>
      )}
    </li>
  );
}
