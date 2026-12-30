// 一項評分：－／數字／＋，和 A～F 五個等級。每次按下去就存（存檔在 use-judge.ts）。
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { GRADES, gradeOf, parseScoreInput, type Criterion } from '../../../shared/score.ts';
import { Icon } from './icons.tsx';

/** 還沒評就按 ±：從這個分數開始 */
const START = 75;
const HOLD_MS = 450;
const REPEAT_MS = 90;

/** 等級註解太長時在哪裡換行；沒列到的就照一般換行 */
const BREAKS = ['沒看過的|點子', '常見|但合理', '看不出|想法', '有自己的|風格', '有些|不一致', '一看|就會玩', '要人教|才會'];
const noteParts = (note: string) => (BREAKS.find((b) => b.replace('|', '') === note) ?? note).split('|');

interface Props {
  c: Criterion;
  value: number | null;
  /** 最新的值（連按、長按時畫面還沒更新，要讀這個） */
  read: () => number | null;
  disabled: boolean;
  onSave: (value: number | null) => void;
  /** 輸入的不是 0～100 的整數 */
  onBad: () => void;
}

/** 按一下走一步；按住不放會連續走 */
function useHold(step: () => void) {
  const latest = useRef(step);
  latest.current = step;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeated = useRef(false);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  return {
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return;
      stop();
      repeated.current = false;
      const tick = () => {
        repeated.current = true;
        latest.current();
        timer.current = setTimeout(tick, REPEAT_MS);
      };
      timer.current = setTimeout(tick, HOLD_MS);
    },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
    onContextMenu: (e: Event) => e.preventDefault(),
    onClick: (e: MouseEvent) => {
      stop();
      // 長按放開時的那一下不算；鍵盤按的（detail 是 0）一定算
      const skip = repeated.current && e.detail !== 0;
      repeated.current = false;
      if (!skip) latest.current();
    },
  };
}

export function CriterionCard(props: Props) {
  const { c, value, disabled } = props;
  const latest = useRef(props);
  latest.current = props;
  // 正在輸入、還沒存的文字；null＝沒有在輸入
  const [draft, setDraftState] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const fresh = useRef(false);
  const setDraft = (t: string | null) => {
    draftRef.current = t;
    setDraftState(t);
  };

  function commit() {
    const text = draftRef.current;
    if (text === null) return;
    setDraft(null);
    const p = latest.current;
    if (p.disabled) return;
    const v = parseScoreInput(text);
    if (v === undefined) p.onBad();
    else if (v !== p.read()) p.onSave(v);
  }
  // 換組、切到別的 App 時，打到一半的數字也要存（手機不一定會先觸發 blur）
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') commit();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', commit);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', commit);
      commit();
    };
  }, []);

  // 輸入框還在用、值剛換掉（按 Enter 存了、不合格回到原值、按 ↑↓）：重新全選，接著打就是新的分數
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (draft === null && input.current && document.activeElement === input.current) input.current.select();
  }, [draft === null, value]);

  function step(delta: number) {
    commit();
    const p = latest.current;
    if (p.disabled) return;
    const cur = p.read();
    const next = cur === null ? START : Math.max(0, Math.min(100, cur + delta));
    if (next !== cur) p.onSave(next);
  }
  function pick(v: number) {
    // 打到一半又按等級：以等級為準
    setDraft(null);
    const p = latest.current;
    if (!p.disabled && v !== p.read()) p.onSave(v);
  }
  const minus = useHold(() => step(-1));
  const plus = useHold(() => step(1));
  const now = value === null ? null : gradeOf(value);

  return (
    <div class="mx-crit" id={`crit-${c.key}`} role="group" aria-label={`${c.label}，占 ${c.tenths * 10}%`}>
      <div class="mx-crit-head">
        <Icon name={c.key} size={26} />
        <h2>
          {c.label}
          <small>{c.tenths * 10}%</small>
        </h2>
        <div class="mx-step">
          <button type="button" class="mx-step-btn" aria-label={`${c.label}減 1 分`} disabled={disabled} {...minus}>
            −
          </button>
          <input
            ref={input}
            type="text"
            inputMode="numeric"
            autocomplete="off"
            enterkeyhint="done"
            aria-label={`${c.label}分數，0 到 100`}
            placeholder="未評"
            disabled={disabled}
            value={draft ?? (value === null ? '' : String(value))}
            // 點進來就全選，直接打新的分數。用滑鼠或手指點時，瀏覽器會在 focus 之後再放游標，所以 click 時再選一次；
            // 不能等下一格才選：打得快時，第一個數字會被蓋掉
            onFocus={(e) => {
              fresh.current = true;
              e.currentTarget.select();
            }}
            onClick={(e) => {
              if (fresh.current && draftRef.current === null) e.currentTarget.select();
              fresh.current = false;
            }}
            onInput={(e) => setDraft(e.currentTarget.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.isComposing) {
                const el = e.currentTarget;
                // 手機：收起鍵盤；電腦：留在原地，可以接著改或按 Tab
                if (matchMedia('(pointer: coarse)').matches) return el.blur();
                commit();
                el.select();
              }
              else if (e.key === 'Escape') setDraft(null);
              else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
                step(e.key === 'ArrowUp' ? 1 : -1);
              }
            }}
          />
          <button type="button" class="mx-step-btn" aria-label={`${c.label}加 1 分`} disabled={disabled} {...plus}>
            ＋
          </button>
        </div>
      </div>
      <div class="mx-grades">
        {GRADES.map((g) => (
          <button
            key={g.letter}
            type="button"
            class="mx-grade"
            aria-pressed={now === g.letter}
            aria-label={`${c.label} ${g.letter} ${c.notes[g.letter]}`}
            disabled={disabled}
            onClick={() => pick(g.value)}
          >
            <span class="mx-grade-letter">{g.letter}</span>
            <span class="mx-grade-note">
              {noteParts(c.notes[g.letter]).map((t) => (
                <span key={t}>{t}</span>
              ))}
            </span>
          </button>
        ))}
      </div>
      <span class="mx-sr" role="status">
        {value === null ? '' : `${c.label} ${value} 分`}
      </span>
    </div>
  );
}
