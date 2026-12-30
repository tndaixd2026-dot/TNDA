// 互評表單的零件：1～5 分的五個大按鈕、會自己長高的文字框、送出後的唯讀內容
import { useLayoutEffect, useRef } from 'preact/hooks';
import { PEER_ITEMS, PEER_ROLE_Q, PEER_SCALE, PEER_TEXT_MAX, PEER_THANKS_Q, type PeerCourse, type PeerForm } from '../../../shared/score.ts';
import { PeerIcon, type PeerIconName } from './icons.tsx';

const ITEM_ICONS: PeerIconName[] = ['people', 'talk', 'check'];
/** 剩這麼多字才顯示還能打幾個字 */
const LEFT_SHOW = 100;

/** 一題：五個大按鈕（原生 radio，方向鍵和螢幕報讀都能用） */
export function ScaleQuestion({ id, index, value, missing, onPick }: { id: string; index: number; value: number | null; missing: boolean; onPick: (n: number) => void }) {
  const item = PEER_ITEMS[index];
  return (
    <div class={`peer-q${missing ? ' peer-q-missing' : ''}`} id={id}>
      <div class="peer-q-head" id={`${id}-t`}>
        <PeerIcon name={ITEM_ICONS[index]} size={26} />
        <strong>{item.label}</strong>
        {missing && <span class="peer-q-tag">還沒選</span>}
        <span class="peer-q-hint">{item.hint}</span>
      </div>
      <div class="peer-opts" role="radiogroup" aria-labelledby={`${id}-t`}>
        {PEER_SCALE.map((word, i) => {
          const n = i + 1;
          return (
            <label key={n} class={`peer-opt${value === n ? ' on' : ''}`}>
              <input type="radio" name={id} value={n} checked={value === n} onChange={() => onPick(n)} />
              <span class="peer-opt-box">
                <span class="peer-opt-n">{n}</span>
                <span class="peer-opt-w">{word}</span>
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

export function TextQuestion({
  id,
  label,
  hint,
  placeholder,
  value,
  missing,
  onInput,
}: {
  id: string;
  label: string;
  hint?: string;
  placeholder: string;
  value: string;
  missing: boolean;
  onInput: (text: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // 跟著內容長高，手機上不用在小框框裡捲
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 4}px`;
  }, [value]);
  const left = PEER_TEXT_MAX - value.length;
  return (
    <div class={`peer-q${missing ? ' peer-q-missing' : ''}`} id={id}>
      <label class="peer-q-label" for={`${id}-in`}>
        {label}
        {missing && <span class="peer-q-tag">還沒寫</span>}
      </label>
      {hint && (
        <p class="peer-q-note" id={`${id}-h`}>
          {hint}
        </p>
      )}
      <textarea
        ref={ref}
        id={`${id}-in`}
        class="peer-text"
        rows={3}
        maxLength={PEER_TEXT_MAX}
        value={value}
        placeholder={placeholder}
        aria-describedby={hint ? `${id}-h ${id}-l` : `${id}-l`}
        onInput={(e) => onInput((e.target as HTMLTextAreaElement).value)}
      />
      <p class={`peer-left${left <= 0 ? ' peer-left-full' : ''}`} id={`${id}-l`}>
        {left <= 0 ? `最多 ${PEER_TEXT_MAX} 字，已經滿了` : left <= LEFT_SHOW ? `還可以寫 ${left} 字` : ''}
      </p>
    </div>
  );
}

/** 自己填的內容（唯讀） */
export function PeerAnswers({ form, members }: { form: PeerForm; members: PeerCourse['members'] }) {
  return (
    <div class="peer-answers">
      {members.map((m) => (
        <section key={m.name} class="peer-ans">
          <h3>{m.self ? '自己' : m.name}</h3>
          <dl class="peer-ans-scores">
            {PEER_ITEMS.map((it, i) => {
              const v = form.scores[m.name]?.[i] ?? null;
              return (
                <div key={it.label}>
                  <dt>{it.label}</dt>
                  <dd>
                    {v === null ? (
                      '沒填'
                    ) : (
                      <>
                        <b>{v}</b> {PEER_SCALE[v - 1]}
                      </>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
          {!m.self && <p class="peer-ans-text">{(form.notes[m.name] ?? '').trim() || '沒寫印象'}</p>}
        </section>
      ))}
      <section class="peer-ans">
        <h3>{PEER_ROLE_Q}</h3>
        <p class="peer-ans-text">{form.role.trim() || '沒寫'}</p>
      </section>
      <section class="peer-ans">
        <h3>{PEER_THANKS_Q}</h3>
        <p class="peer-ans-text">{form.thanks.trim() || '沒寫'}</p>
      </section>
    </div>
  );
}
