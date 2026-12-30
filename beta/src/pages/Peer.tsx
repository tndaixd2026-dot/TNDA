// 學生互評：一次填一個人，自動存檔，填完送出；截止前可以改了再送出一次。
// 資料和存檔在 ui/peer/store.ts（切換分頁、斷線都不會掉）。
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { splitGroupLabel } from '../../shared/roster.ts';
import { longCountdown, peerPersonDone, PEER_ITEMS, PEER_ROLE_Q, PEER_THANKS_Q, taipeiDateTime, type PeerForm } from '../../shared/score.ts';
import type { CourseId } from '../../shared/types.ts';
import { useConfirm } from '../ui/confirm.tsx';
import { reducedMotion } from '../ui/motion.ts';
import { PeerAnswers, ScaleQuestion, TextQuestion } from '../ui/peer/fields.tsx';
import { PeerIcon } from '../ui/peer/icons.tsx';
import { isBlank, missingCount, sameForm, type PeerApi, type PeerSlot, type PeerStore, type SaveStatus } from '../ui/peer/store.ts';
import type { PageProps } from './Home.tsx';

const COURSE_NAME: Record<CourseId, string> = { wed: 'VSAI（週三）', thu: '跨域（週四）' };
/** 最後兩題那一頁（其他頁用組員姓名） */
const LAST = '#last';

/** 截止時間剛好是午夜時，寫成前一天 23:59，比較不會看錯日期 */
function deadlineText(t: number): string {
  return taipeiDateTime((t + 8 * 3600_000) % 86_400_000 === 0 ? t - 60_000 : t);
}

export function Peer({ now, peer, onInvest }: PageProps & { peer: PeerApi; /** 投資開盤中才有 */ onInvest?: () => void }) {
  const { store } = peer;
  const data = store.data;
  const course = store.course;
  const slot = course ? store.slots[course] : undefined;
  // 填到一半時間到了：回到最上面，才看得到「已截止」
  const over = !!slot && now >= slot.info.closeAt;
  const wasOver = useRef({ course, over });
  useLayoutEffect(() => {
    const prev = wasOver.current;
    wasOver.current = { course, over };
    if (over && !prev.over && prev.course === course) toTop();
  }, [course, over]);

  if (!data) {
    return (
      <main class="peer">
        <Head />
        <div class="peer-body">
          {store.loadError ? (
            <Notice icon="offline" title="連不上，正在再試一次">
              <button type="button" class="btn btn-lg btn-outline" onClick={() => void store.refresh()}>
                現在再試
              </button>
            </Notice>
          ) : (
            <p class="loading" role="status">
              載入中…
            </p>
          )}
        </div>
      </main>
    );
  }
  if (!course || !slot) {
    return (
      <main class="peer">
        <Head />
        <div class="peer-body">
          <Notice icon="people" title="名單上沒有你的組">
            <p>請找助教確認</p>
          </Notice>
        </div>
      </main>
    );
  }

  const { info } = slot;
  const notYet = now < data.openAt;
  const closed = !notYet && now >= info.closeAt;
  const all = data.courses.map((c) => store.slots[c.course]!);
  const untouched = !store.started && all.every((s) => s.info.submittedAt === null && isBlank(s.form, s.info.members));

  let body: ComponentChildren;
  if (notYet) body = <NotYet openAt={data.openAt} now={now} />;
  else if (closed) body = <Closed slot={slot} course={course} />;
  else if (untouched) body = (
      <Before
        onStart={() => {
          store.startFilling();
          toTop();
        }}
      />
    );
  else if (info.submittedAt !== null && !slot.editing) body = <Done store={store} slot={slot} course={course} now={now} onInvest={onInvest} />;
  else body = <Filling key={course} store={store} slot={slot} course={course} />;

  return (
    <main class="peer">
      <Head>
        {data.courses.length > 1 && (
          <div class="peer-courses" role="group" aria-label="選擇課程">
            {data.courses.map((c) => (
              <button key={c.course} type="button" class={`peer-course${c.course === course ? ' on' : ''}`} aria-pressed={c.course === course} onClick={() => store.choose(c.course)}>
                <strong>{COURSE_NAME[c.course]}</strong>
                <CourseState slot={store.slots[c.course]!} now={now} openAt={data.openAt} />
              </button>
            ))}
          </div>
        )}
        <p class="peer-what">
          {COURSE_NAME[course]}
          {info.counted ? '會算進學期成績 30%' : '不計分，給業師參考'}
        </p>
        <p class="peer-when">
          <GroupLine group={info.group} />
          {!notYet && !closed && <Deadline closeAt={info.closeAt} extended={info.extended} now={now} />}
        </p>
      </Head>
      {body}
    </main>
  );
}

function Head({ children }: { children?: ComponentChildren }) {
  return (
    <div class="peer-head">
      <div class="peer-head-in">
        <h1>組員互評</h1>
        {children}
      </div>
    </div>
  );
}

function GroupLine({ group }: { group: string }) {
  const { short, nick } = splitGroupLabel(group);
  return (
    <span>
      {short} {nick}
    </span>
  );
}

function Deadline({ closeAt, extended, now }: { closeAt: number; extended: boolean; now: number }) {
  const left = closeAt - now;
  return (
    <span class={left < 3600_000 ? 'peer-soon' : undefined}>
      {extended ? `你的時間延長到 ${deadlineText(closeAt)}` : `${deadlineText(closeAt)} 前都可以改`}
      {left < 86_400_000 && <b>剩 {longCountdown(left)}</b>}
    </span>
  );
}

function CourseState({ slot, now, openAt }: { slot: PeerSlot; now: number; openAt: number }) {
  const { info, form } = slot;
  const done = (text: string) => (
    <span class="peer-course-state">
      <PeerIcon name="check" size={16} width={3.5} />
      {text}
    </span>
  );
  if (now < openAt) return <span class="peer-course-state">還沒開放</span>;
  if (info.submittedAt !== null) {
    if (now < info.closeAt && slot.editing && !sameForm(form, info.submitted, info.members)) return <span class="peer-course-state">改了還沒送</span>;
    return done('已送出');
  }
  if (now >= info.closeAt) return <span class="peer-course-state">沒有送出</span>;
  const n = missingCount(form, info.members);
  return <span class="peer-course-state">{n === 0 ? '填完了，還沒送' : `還有 ${n} 項`}</span>;
}

function Notice({ icon, title, children }: { icon: 'offline' | 'people' | 'clock' | 'check'; title: string; children?: ComponentChildren }) {
  return (
    <section class="peer-notice">
      <span class="peer-notice-icon">
        <PeerIcon name={icon} size={36} width={icon === 'check' ? 3 : 2} />
      </span>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** 誰看得到 */
function WhoSees() {
  return (
    <ul class="peer-who">
      <li>
        <PeerIcon name="eye" />
        <span>
          <strong>老師和助教</strong>看得到你填的全部內容
        </span>
      </li>
      <li>
        <PeerIcon name="eyeOff" />
        <span>
          <strong>其他同學</strong>看不到
        </span>
      </li>
      <li>
        <PeerIcon name="noName" />
        <span>
          <strong>業師</strong>看得到平均和印象，不會寫是誰寫的
        </span>
      </li>
    </ul>
  );
}

function Before({ onStart }: { onStart: () => void }) {
  return (
    <div class="peer-body">
      <section class="peer-before">
        <h2>開始前先看</h2>
        <WhoSees />
        <ul class="peer-who peer-who-2">
          <li>
            <PeerIcon name="save" />
            <span>會自動存檔，可以分幾次填</span>
          </li>
        </ul>
        <button type="button" class="btn btn-solid btn-lg btn-block peer-go" onClick={onStart}>
          開始填
          <PeerIcon name="arrow" size={20} />
        </button>
      </section>
    </div>
  );
}

function NotYet({ openAt, now }: { openAt: number; now: number }) {
  return (
    <div class="peer-body">
      <Notice icon="clock" title={`${taipeiDateTime(openAt)} 開放`}>
        <p>還有 {longCountdown(openAt - now)}，時間到這裡會自動打開</p>
      </Notice>
      <section class="peer-before">
        <h2>先知道這些</h2>
        <WhoSees />
      </section>
    </div>
  );
}

function Closed({ slot, course }: { slot: PeerSlot; course: CourseId }) {
  const { info, form } = slot;
  if (info.submitted && info.submittedAt !== null) {
    const changed = slot.editing && !sameForm(form, info.submitted, info.members);
    return (
      <div class="peer-body">
        <Notice icon="check" title="已送出">
          <p>
            {COURSE_NAME[course]}
            {taipeiDateTime(info.submittedAt)} 送出
          </p>
          <p>互評已截止，不能再改</p>
          {changed && <p>後來改的內容沒有重新送出，以上一次送出的為準</p>}
        </Notice>
        <h2 class="peer-sub">你填的內容</h2>
        <PeerAnswers form={info.submitted} members={info.members} />
      </div>
    );
  }
  return (
    <div class="peer-body">
      <Notice icon="clock" title="互評已截止，你還沒送出">
        <p>請找助教，助教可以幫你延長時間</p>
      </Notice>
      {!isBlank(form, info.members) && (
        <>
          <h2 class="peer-sub">填到一半的內容還留著</h2>
          <PeerAnswers form={form} members={info.members} />
        </>
      )}
    </div>
  );
}

function Done({ store, slot, course, now, onInvest }: { store: PeerStore; slot: PeerSlot; course: CourseId; now: number; onInvest?: () => void }) {
  const { info } = slot;
  const title = useRef<HTMLHeadingElement>(null);
  // 剛送出、切換課程時從上面看起
  useLayoutEffect(() => {
    toTop();
    title.current?.focus({ preventScroll: true });
  }, [course, info.submittedAt]);
  const next = store.data!.courses.map((c) => store.slots[c.course]!).find((s) => s.info.course !== course && s.info.submittedAt === null && now < s.info.closeAt);
  const both = store.data!.courses.length > 1 && !next;
  return (
    <div class="peer-body">
      <section class="peer-notice peer-done">
        <span class="peer-notice-icon">
          <PeerIcon name="check" size={36} width={3} />
        </span>
        <h2 ref={title} tabIndex={-1}>
          {both ? '兩堂都送出了' : '已送出'}
        </h2>
        <p>
          {COURSE_NAME[course]}
          {taipeiDateTime(info.submittedAt!)} 送出
        </p>
        {next && (
          <button type="button" class="btn btn-solid btn-lg btn-block peer-go" onClick={() => store.choose(next.info.course)}>
            <span>
              接著填{COURSE_NAME[next.info.course]}
              <small>還有 {missingCount(next.form, next.info.members)} 項</small>
            </span>
            <PeerIcon name="arrow" size={20} />
          </button>
        )}
        {!next && onInvest && (
          <button type="button" class="btn btn-solid btn-lg btn-block peer-go" onClick={onInvest}>
            投資開盤中，去投資
            <PeerIcon name="arrow" size={20} />
          </button>
        )}
      </section>
      <section class="peer-again">
        <p>{deadlineText(info.closeAt)} 前都可以改，改完要再送出一次。沒重新送出前，以這一次送出的為準</p>
        <button type="button" class="btn btn-lg btn-outline" onClick={() => store.edit(course)}>
          <PeerIcon name="pencil" size={20} />
          修改
        </button>
      </section>
      <details class="peer-more">
        <summary>
          看我填的內容
          <PeerIcon name="down" size={20} />
        </summary>
        <PeerAnswers form={info.submitted ?? slot.form} members={info.members} />
      </details>
    </div>
  );
}

function toTop() {
  window.scrollTo(0, 0);
}

// ---------- 填寫 ----------

const qid = (i: number) => `peer-q${i + 1}`;
const NOTE_ID = 'peer-note';
const ROLE_ID = 'peer-role';
const THANKS_ID = 'peer-thanks';

/** 第一個沒填的地方 */
function firstMissing(form: PeerForm, members: PeerSlot['info']['members']): { page: string; id: string } | null {
  for (const m of members) {
    const i = [0, 1, 2].findIndex((k) => (form.scores[m.name]?.[k] ?? null) === null);
    if (i >= 0) return { page: m.name, id: qid(i) };
    if (!m.self && !(form.notes[m.name] ?? '').trim()) return { page: m.name, id: NOTE_ID };
  }
  if (!form.role.trim()) return { page: LAST, id: ROLE_ID };
  if (!form.thanks.trim()) return { page: LAST, id: THANKS_ID };
  return null;
}

/** 手機鍵盤打開中：把固定在底下的按鈕收起來，正在打的字才看得到 */
function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let width = window.innerWidth;
    let base = vv.height * vv.scale;
    const check = () => {
      const h = vv.height * vv.scale;
      if (window.innerWidth !== width) {
        width = window.innerWidth;
        base = h;
      }
      base = Math.max(base, h);
      setOpen(document.activeElement?.tagName === 'TEXTAREA' && base - h > 120);
    };
    vv.addEventListener('resize', check);
    return () => vv.removeEventListener('resize', check);
  }, []);
  return open;
}

function Filling({ store, slot, course }: { store: PeerStore; slot: PeerSlot; course: CourseId }) {
  const { info, form } = slot;
  const { members } = info;
  const { ask, node: confirmNode } = useConfirm();
  const [error, setError] = useState<string | null>(null);
  /** 按過「還有 N 項」：把沒填的標出來 */
  const [mark, setMark] = useState(false);
  const target = useRef<string | null>(null);
  const [jump, setJump] = useState(0);
  const typing = useKeyboardOpen();
  // 鍵盤打開後，正在打的框框如果被蓋住就捲上來
  useEffect(() => {
    const vv = window.visualViewport;
    if (!typing || !vv) return;
    const timer = setTimeout(() => {
      const box = document.activeElement?.getBoundingClientRect();
      if (!box) return;
      const over = box.bottom - (vv.offsetTop + vv.height - 12);
      if (over > 0) window.scrollBy(0, Math.min(over, box.top - vv.offsetTop - 90));
    }, 250);
    return () => clearTimeout(timer);
  }, [typing]);
  const status = store.status(course);
  // 恢復連線、補存好了：「沒有網路，還沒送出」就不用再顯示
  useEffect(() => {
    if (status === 'saved') setError(null);
  }, [status]);

  const pages = [...members.map((m) => m.name), LAST];
  const saved = store.page[course];
  const page = saved && pages.includes(saved) ? saved : (firstMissing(form, members)?.page ?? pages[0]);
  // 記住一開始打開的那一頁：填完最後一項時不要自己跳走
  useEffect(() => {
    if (store.page[course] !== page) store.goto(course, page);
  }, [course, page]);

  const member = members.find((m) => m.name === page) ?? null;
  const lastDone = form.role.trim() !== '' && form.thanks.trim() !== '';
  const pageDone = (p: string) => (p === LAST ? lastDone : peerPersonDone(form, members.find((m) => m.name === p)!));
  const pageName = (p: string) => (p === LAST ? '最後兩題' : members.find((m) => m.name === p)!.self ? '自己' : p);
  const missing = missingCount(form, members);
  // 下一個還沒填完的：從這一頁往後找，繞一圈
  const at = pages.indexOf(page);
  const next = [...pages.slice(at + 1), ...pages.slice(0, at)].find((p) => !pageDone(p)) ?? null;
  const resend = info.submittedAt !== null;

  function go(p: string, focusId?: string) {
    target.current = focusId ?? 'peer-title';
    store.goto(course, p);
    setJump((n) => n + 1);
  }
  // 換人或跳到沒填的地方：畫面換好之後捲過去，焦點也移過去
  useLayoutEffect(() => {
    const id = target.current;
    if (!id) return;
    target.current = null;
    const box = document.getElementById(id);
    if (!box) return;
    const smooth = reducedMotion() ? 'auto' : 'smooth';
    if (id === 'peer-title') {
      box.focus({ preventScroll: true });
      // 名單還看得到就不要動；捲到下面了才拉回名單的位置
      const cols = document.querySelector('.peer-cols');
      const top = cols?.getBoundingClientRect().top ?? 0;
      if (cols && (top < 44 || top > window.innerHeight * 0.6)) cols.scrollIntoView({ block: 'start', behavior: 'auto' });
    } else {
      box.querySelector<HTMLElement>('input, textarea')?.focus({ preventScroll: true });
      box.scrollIntoView({ block: 'center', behavior: smooth });
    }
  }, [jump]);

  function setScore(name: string, i: number, n: number) {
    store.update(course, (f) => {
      const row = [0, 1, 2].map((k) => (k === i ? n : (f.scores[name]?.[k] ?? null)));
      return { ...f, scores: { ...f.scores, [name]: row } };
    });
  }

  async function main() {
    setError(null);
    if (missing > 0) {
      const m = firstMissing(form, members);
      setMark(true);
      if (m) go(m.page, m.id);
      return;
    }
    const err = await store.submit(course);
    if (err) setError(err);
  }

  async function revert() {
    if (!sameForm(form, info.submitted, members)) {
      const ok = await ask({ title: '不要剛剛的修改？', body: `會回到 ${taipeiDateTime(info.submittedAt!)} 送出的內容`, ok: '不要了', tone: 'danger' });
      if (!ok) return;
    }
    store.revert(course);
  }

  return (
    <div class={`peer-body peer-filling${typing ? ' peer-typing' : ''}`}>
      {resend && (
        <section class="peer-editing">
          <p>
            <strong>修改中</strong>
            改完要再送出一次。沒重新送出前，以 {taipeiDateTime(info.submittedAt!)} 送出的為準
          </p>
          <button type="button" class="btn btn-outline" onClick={() => void revert()}>
            不改了
          </button>
        </section>
      )}
      {members.length === 1 && <p class="peer-solo">這組只有你一個人，填自己和最後兩題就好</p>}
      <div class="peer-cols">
        <nav class="peer-people" aria-label="選擇要評的人">
          {pages.map((p) => {
            const done = pageDone(p);
            return (
              <button key={p} type="button" class={`peer-tab${p === page ? ' on' : ''}${done ? ' done' : ''}`} aria-current={p === page ? 'step' : undefined} onClick={() => go(p)}>
                <PeerIcon name={done ? 'check' : p === LAST ? 'pencil' : 'person'} width={done ? 3.5 : 2} />
                <span class="peer-tab-name">
                  {p === LAST ? (
                    <>
                      最後
                      <wbr />
                      兩題
                    </>
                  ) : (
                    pageName(p)
                  )}
                </span>
                {done && <span class="app-sr">填完了</span>}
              </button>
            );
          })}
        </nav>

        <section class="peer-form" key={page} aria-labelledby="peer-title">
          <h2 id="peer-title" tabIndex={-1}>
            {member ? (member.self ? '你給自己打幾分' : `你給${member.name}打幾分`) : '最後兩題，寫一次就好'}
          </h2>
          {member?.self && <p class="peer-form-note">自己打的分數只當參考，不算分</p>}
          {member &&
            PEER_ITEMS.map((_, i) => (
              <ScaleQuestion
                key={i}
                id={qid(i)}
                index={i}
                value={form.scores[member.name]?.[i] ?? null}
                missing={mark && (form.scores[member.name]?.[i] ?? null) === null}
                onPick={(n) => setScore(member.name, i, n)}
              />
            ))}
          {member && !member.self && (
            <TextQuestion
              id={NOTE_ID}
              label={`對${member.name}的印象，或合作後的感想`}
              placeholder="例如幫了什麼忙，或討論時給你的感覺"
              value={form.notes[member.name] ?? ''}
              missing={mark && !(form.notes[member.name] ?? '').trim()}
              onInput={(t) => store.update(course, (f) => ({ ...f, notes: { ...f.notes, [member.name]: t } }))}
            />
          )}
          {!member && (
            <>
              <TextQuestion
                id={ROLE_ID}
                label={PEER_ROLE_Q}
                hint="業師會看到，寫在你的名字下面"
                placeholder="例如畫面設計、感測器、上台報告"
                value={form.role}
                missing={mark && !form.role.trim()}
                onInput={(t) => store.update(course, (f) => ({ ...f, role: t }))}
              />
              <TextQuestion
                id={THANKS_ID}
                label={PEER_THANKS_Q}
                hint="業師會看到，不會寫是誰寫的"
                placeholder="寫一件就好"
                value={form.thanks}
                missing={mark && !form.thanks.trim()}
                onInput={(t) => store.update(course, (f) => ({ ...f, thanks: t }))}
              />
            </>
          )}
          {next && (
            <button type="button" class="btn btn-lg btn-outline btn-block peer-next" onClick={() => go(next)}>
              {next === LAST ? '下一步，最後兩題' : `下一位，${pageName(next)}`}
              <PeerIcon name="arrow" size={20} />
            </button>
          )}
          <details class="peer-more peer-more-small">
            <summary>
              誰看得到我寫的
              <PeerIcon name="down" size={20} />
            </summary>
            <WhoSees />
          </details>
        </section>
      </div>

      <div class="peer-bar">
        {error && (
          <p class="peer-bar-error" role="alert">
            {error}
          </p>
        )}
        <div class="peer-bar-in">
          <SaveState status={status} />
          <button type="button" class={`btn btn-lg peer-main ${missing > 0 ? 'btn-outline' : 'btn-solid'}`} disabled={slot.submitting} onClick={() => void main()}>
            {slot.submitting ? '送出中…' : missing > 0 ? `還有 ${missing} 項沒填` : resend ? '重新送出' : '送出'}
          </button>
        </div>
      </div>
      {confirmNode}
    </div>
  );
}

const SAVE_TEXT: Record<SaveStatus, string> = {
  idle: '會自動存檔',
  saving: '存檔中…',
  saved: '已自動存好',
  offline: '還沒存到，恢復連線會自動存',
  error: '還沒存到，正在再試一次',
};

function SaveState({ status }: { status: SaveStatus }) {
  const bad = status === 'offline' || status === 'error';
  // 螢幕報讀只唸「沒存到」和「恢復了」，不要每打幾個字就唸一次
  const wasBad = useRef(false);
  const [say, setSay] = useState('');
  useEffect(() => {
    if (bad) {
      wasBad.current = true;
      setSay(SAVE_TEXT[status]);
    } else if (wasBad.current && status === 'saved') {
      wasBad.current = false;
      setSay('已經補存好了');
    }
  }, [status]);
  return (
    <span class={`peer-save peer-save-${status}`}>
      <PeerIcon name={bad ? 'offline' : status === 'saved' ? 'check' : 'save'} size={18} width={status === 'saved' ? 3 : 2} />
      {SAVE_TEXT[status]}
      <span class="app-sr" role="status">
        {say}
      </span>
    </span>
  );
}
