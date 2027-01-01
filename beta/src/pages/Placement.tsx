// 作品名稱和道具擺位：一組一份，同組的人都能填、都能改。
// 有人填過時先給看是誰、什麼時候、填了什麼，再問要不要修改；真的要改才打開擺位圖。
import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { lacksWork, onlyOwnOnPlan, openingForm, ownOnPlan, PLACEMENT_MAX, placementOpenAt, placeLines, placementForm, samePlacement, WORK_MAX, type PlacementCourse, type PlacementForm, type PlacementSaved } from '../../shared/placement.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import { longCountdown, taipeiDateTime } from '../../shared/score.ts';
import { courseLabel, type CourseId } from '../../shared/types.ts';
import { ApiError } from '../api.ts';
import { DAY_MS, deadlineDay } from '../ui/deadline.ts';
import { PlacePlan } from '../ui/PlacePlan.tsx';
import { PeerIcon, type PeerIconName } from '../ui/peer/icons.tsx';
import { baseOf, readDraft, writeDraft, type PlacementApi } from '../ui/use-placement.ts';
import { HAS_PREVIEW } from './Preview.tsx';

interface PlacementProps {
  me: string;
  now: number;
  place: PlacementApi;
  course: CourseId | null;
  onCourse: (c: CourseId) => void;
  onEdit: (c: PlacementCourse) => void;
  /** 剛從填寫的畫面回來：游標放到標題 */
  land: RefObject<boolean>;
  /** 填到一半被換到別組、不在那堂課了：要說的話 */
  moved: string | null;
}

export function Placement({ me, now, place, course, onCourse, onEdit, land, moved }: PlacementProps) {
  const { data } = place;
  const cur = data?.courses.find((c) => c.course === course) ?? data?.courses[0];
  if (!data || !cur) {
    return (
      <main class="peer">
        <Head />
        <div class="peer-body">
          {data ? (
            <Notice icon="people" title="名單上沒有你的組">
              <p>請找助教確認</p>
            </Notice>
          ) : place.failed ? (
            <Notice icon="offline" title="連不上，正在再試一次">
              <button type="button" class="btn btn-lg btn-outline" onClick={() => void place.refresh()}>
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
  const { short, nick } = splitGroupLabel(cur.group);
  return (
    <main class="peer">
      <Head>
        {data.courses.length > 1 && (
          <div class="peer-courses" role="group" aria-label="選擇課程">
            {data.courses.map((c) => (
              <button key={c.course} type="button" class={`peer-course${c.course === cur.course ? ' on' : ''}`} aria-pressed={c.course === cur.course} onClick={() => onCourse(c.course)}>
                <strong>{courseLabel(c.course)}</strong>
                <span class="peer-course-state">
                  {c.saved && !lacksWork(c) && <PeerIcon name="check" size={16} width={3.5} />}
                  {!c.saved ? '還沒有人填' : lacksWork(c) ? '還沒寫作品名稱' : `${c.saved.mine ? '你' : c.saved.by}填好了`}
                </span>
              </button>
            ))}
          </div>
        )}
        <p class="peer-what">
          {courseLabel(cur.course)}
          {short} {nick}
        </p>
        <p class="peer-when">你們的作品名稱，還有上台時電視、鏡頭和自己帶的道具要放在哪裡</p>
        {data.closeAt !== null && (data.open || now >= data.closeAt) && <Deadline closeAt={data.closeAt} now={now} />}
      </Head>
      <div class="peer-body">
        {moved && <Moved text={moved} />}
        <Body key={cur.course} me={me} cur={cur} open={placementOpenAt(data, now)} onEdit={() => onEdit(cur)} land={land} />
      </div>
    </main>
  );
}

/** 什麼時候截止。剩不到一天時加上倒數 */
function Deadline({ closeAt, now }: { closeAt: number; now: number }) {
  const left = closeAt - now;
  return (
    <p class={`plc-due${left > 0 && left < 3600_000 ? ' peer-soon' : ''}`}>
      {left > 0 ? `${deadlineDay(closeAt)} 截止` : `已在 ${deadlineDay(closeAt)} 截止`}
      {left > 0 && left < DAY_MS && <b>剩 {longCountdown(left)}</b>}
    </p>
  );
}

function Head({ children }: { children?: ComponentChildren }) {
  return (
    <div class="peer-head">
      <div class="peer-head-in">
        <h1>作品名稱和道具</h1>
        {children}
      </div>
    </div>
  );
}

/** 填寫的畫面被關掉的原因：游標放過來，報讀的人才知道發生什麼事 */
function Moved({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return (
    <p class="plc-moved" ref={ref} tabIndex={-1}>
      {text}
    </p>
  );
}

function Notice({ icon, title, children }: { icon: PeerIconName; title: string; children?: ComponentChildren }) {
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

function Body({ me, cur, open, onEdit, land }: { me: string; cur: PlacementCourse; open: boolean; onEdit: () => void; land: RefObject<boolean> }) {
  const { saved } = cur;
  // 按過「不用，這樣就好」的那一份；之後有人又改了就再問一次
  const [kept, setKept] = useState(0);
  const [, redraw] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (!land.current) return;
    land.current = false;
    title.current?.focus({ preventScroll: true });
  }, []);
  const draft = readDraft(me, cur);
  function drop() {
    writeDraft(me, cur, null);
    redraw((n) => n + 1);
    title.current?.focus({ preventScroll: true });
  }

  if (!saved) {
    if (!open) {
      return (
        <Notice icon="clock" title="已經截止，你們這組還沒填">
          <p>{draft ? '你填到一半的內容沒有存進去，請直接找助教' : '請直接找助教'}</p>
        </Notice>
      );
    }
    return (
      <section class="peer-before">
        <h2 ref={title} tabIndex={-1}>
          還沒有人填
        </h2>
        <ul class="peer-who">
          <li>
            <PeerIcon name="people" />
            <span>
              <strong>一組填一份</strong>，先和組員討論好，派一個人填就可以
            </span>
          </li>
          <li>
            <PeerIcon name="pencil" />
            <span>填好以後，同組的每個人都看得到，也都可以改</span>
          </li>
        </ul>
        <button type="button" class="btn btn-solid btn-lg btn-block peer-go" onClick={onEdit}>
          {draft ? '接著填' : '開始填'}
          <PeerIcon name="arrow" size={20} />
        </button>
        {draft && (
          <div class="plc-half">
            <p>你上次填到一半的內容還在，還沒有儲存</p>
            <button type="button" class="link-btn" onClick={drop}>
              清掉重填
            </button>
          </div>
        )}
      </section>
    );
  }

  const who = saved.mine ? '你' : saved.by;
  const calm = saved.mine || kept === saved.at;
  // 填的時候還沒決定：打開就請他們補，不用問要不要改
  const noName = lacksWork(cur);
  return (
    <>
      <section class="peer-notice peer-done">
        <span class="peer-notice-icon">
          <PeerIcon name={noName ? 'pencil' : 'check'} size={36} width={noName ? 2 : 3} />
        </span>
        <h2 ref={title} tabIndex={-1}>
          {noName ? '還沒寫作品名稱' : `${who}已經填好了`}
        </h2>
        <p>
          {noName ? `${who} ${taipeiDateTime(saved.at)} 填好了道具` : `${taipeiDateTime(saved.at)} 儲存`}
        </p>
        {!open ? (
          <p>已經截止，要改請找助教{draft && '。你改到一半的內容沒有存進去'}</p>
        ) : draft ? (
          <>
            <p class="plc-ask">{draft.base === saved.at ? '你上次改到一半，還沒有儲存' : saved.mine ? '這台裝置還有你改到一半的內容，還沒有儲存' : `你填到一半的時候，${saved.by}存了這一份`}</p>
            <div class="plc-choices">
              <button type="button" class="btn btn-solid btn-lg" onClick={onEdit}>
                接著改我的
              </button>
              <button type="button" class="btn btn-lg btn-outline" onClick={drop}>
                不要了，用存好的這一份
              </button>
            </div>
          </>
        ) : noName ? (
          <div class="plc-choices">
            <button type="button" class="btn btn-solid btn-lg" onClick={onEdit}>
              <PeerIcon name="pencil" size={20} />
              寫作品名稱
            </button>
          </div>
        ) : calm ? (
          <div class="plc-choices">
            {!saved.mine && <p>好，就用這一份</p>}
            <button type="button" class="btn btn-lg btn-outline" onClick={onEdit}>
              <PeerIcon name="pencil" size={20} />
              修改
            </button>
          </div>
        ) : (
          <>
            <p class="plc-ask">需要再修改嗎？</p>
            <div class="plc-choices">
              <button
                type="button"
                class="btn btn-solid btn-lg"
                onClick={() => {
                  setKept(saved.at);
                  title.current?.focus({ preventScroll: true });
                }}
              >
                不用，這樣就好
              </button>
              <button type="button" class="btn btn-lg btn-outline" onClick={onEdit}>
                <PeerIcon name="pencil" size={20} />
                我要修改
              </button>
            </div>
          </>
        )}
      </section>
      <h2 class="peer-sub">{saved.mine ? '你填的內容' : `${saved.by}填的內容`}</h2>
      <PlacementAnswers form={saved} />
    </>
  );
}

/** 填好的內容（唯讀） */
export function PlacementAnswers({ form }: { form: PlacementForm }) {
  return (
    <dl class="plc-ans">
      <div>
        <dt>作品名稱</dt>
        <dd class="peer-ans-text">{form.work ? <strong>{form.work}</strong> : '還沒寫'}</dd>
      </div>
      <div>
        <dt>放在哪裡</dt>
        <dd>
          <PlaceList form={form} />
        </dd>
      </div>
      <div>
        <dt>自己帶的道具</dt>
        <dd class="peer-ans-text">{form.own || '沒有'}</dd>
      </div>
      {form.note && (
        <div>
          <dt>補充</dt>
          <dd class="peer-ans-text">{form.note}</dd>
        </div>
      )}
    </dl>
  );
}

/** 一樣道具一行：「電視：離 LED 2.5 公尺…」的冒號前面是道具名稱 */
export function PlaceList({ form }: { form: PlacementForm }) {
  return (
    <ul class="plc-lines">
      {placeLines(form).map((line) => {
        const m = form.code !== null ? /^([^：]{1,12})：(.+)$/.exec(line) : null;
        return (
          <li key={line}>
            {m ? (
              <>
                <strong>{m[1]}</strong>
                <span>{m[2]}</span>
              </>
            ) : (
              <span>{line}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ---------- 填寫 ----------

type Step = 'plan' | 'text' | 'clash';

/** 填寫中：整個畫面都給它，不顯示分頁列。① 在圖上擺 ② 作品名稱、自己帶的道具、補充，儲存 */
export function PlacementEditor({ me, now, cur, place, onDone }: { me: string; now: number; cur: PlacementCourse; place: PlacementApi; /** say：關掉以後要說的話 */ onDone: (say: string | null) => void }) {
  // 打開時看到的那一份。之後組員存了新的，儲存時資料庫會擋下來，讓人選要留哪一份
  const [opened] = useState(cur);
  const [draft] = useState(() => readDraft(me, cur));
  const [base, setBase] = useState(draft?.base ?? baseOf(cur));
  const [form, setForm] = useState<PlacementForm>(draft?.form ?? openingForm(cur));
  // 圖打不開，或看不出是第幾組：改用文字寫
  const [noPlan, setNoPlan] = useState(cur.stage === null);
  // 之前是用文字寫的：先看那段文字，自己要換成圖才換，不然圖一打開就會把它蓋掉
  const [byText, setByText] = useState(form.code === null && form.place.trim() !== '');
  // 換成圖之前寫的文字、換成文字之前的擺位代碼：反悔時拿得回來
  const [wrote, setWrote] = useState(form.code !== null ? (draft?.wrote ?? '') : '');
  const plan = useRef(form.code ?? draft?.plan ?? cur.saved?.code ?? '');
  const [round, setRound] = useState(0);
  const planOn = !noPlan && !byText;
  // 只差作品名稱的，打開就是寫名稱的那一步
  const [step, setStep] = useState<Step>(planOn && !lacksWork(cur) ? 'plan' : 'text');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<'work' | 'place' | 'own' | null>(null);
  // 按過「還沒決定，先存其他的」：不再問作品名稱
  const noWork = useRef(false);
  // 圖打開時會先回報一次現在的擺位，那不算改過
  const fresh = useRef(true);
  const title = useRef<HTMLHeadingElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const latest = useRef(form);

  const { short, nick } = splitGroupLabel(cur.group);
  const writing = form.code === null;
  const closed = place.data !== null && !placementOpenAt(place.data, now);
  const closeAt = place.data?.closeAt ?? null;
  // 剛剛說「已經截止」，助教又延長了：那句話要收掉
  useEffect(() => {
    if (!closed) setError(null);
  }, [closed]);

  useLayoutEffect(() => {
    page.current?.scrollTo(0, 0);
    title.current?.focus({ preventScroll: true });
  }, [step]);

  function keep(next: PlacementForm, on: number, text = wrote) {
    writeDraft(me, opened, samePlacement(next, openingForm(opened)) ? null : { form: next, base: on, wrote: text || undefined, plan: plan.current || undefined });
  }
  function change(part: Partial<PlacementForm>, how: { draft?: boolean; wrote?: string } = {}) {
    const next = { ...latest.current, ...part };
    latest.current = next;
    if (next.code !== null) plan.current = next.code;
    setForm(next);
    // 圖在後面載入完會自己回報一次，不是人改的：剛說的「還沒寫」「沒有存到」要留著
    if (how.draft === false) return;
    setError(null);
    setMissing(null);
    keep(next, base, how.wrote);
  }

  function toPlan() {
    setWrote(writing ? form.place.trim() : '');
    setByText(false);
    setNoPlan(false);
    setRound((n) => n + 1);
    setError(null);
    setMissing(null);
    fresh.current = true;
    setStep('plan');
  }
  function backToText() {
    change({ code: null, lines: [], place: wrote }, { wrote: '' });
    setWrote('');
    setByText(true);
    setStep('text');
  }

  function ask(field: 'work' | 'place' | 'own') {
    setMissing(field);
    setStep('text');
    requestAnimationFrame(() => document.getElementById(`plc-${field}`)?.focus());
  }

  async function save(on: number, send: PlacementForm = form) {
    if (busy) return;
    if (!send.work.trim() && !noWork.current) return ask('work');
    if (send.code === null && !send.place.trim()) return ask('place');
    if (ownOnPlan(send) && !send.own.trim()) return ask('own');
    setBusy(true);
    setError(null);
    try {
      if ((await place.save(opened, send, on)) === 'conflict') setStep('clash');
      else {
        writeDraft(me, opened, null);
        onDone('存好了，同組的人都看得到');
        return;
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '連不上，還沒有存到，請再試一次');
    }
    setBusy(false);
  }

  const theirs = cur.saved;
  // 兩份要選一份時：自己還沒寫作品名稱、組員寫了，就把組員寫的名稱一起留著
  const mine = form.work.trim() || !theirs?.work ? form : { ...form, work: theirs.work };
  // 填的時候組員存了新的一份
  const newer = step !== 'clash' && !busy && theirs && theirs.at !== base && !samePlacement(form, placementForm(theirs)) ? theirs : null;
  const steps = !planOn ? null : step === 'plan' ? '1／2' : '2／2';
  // 圖上的自備道具和這裡寫的要對得起來，助教才知道是什麼、放哪裡
  const onPlan = ownOnPlan(form);
  const ownHint = !onPlan
    ? '你們自己準備、要放到台上的東西，寫名稱和數量。沒有就留空'
    : `你們在圖上放了自備道具，寫名稱和數量${planOn ? `。沒有要帶的話，回圖上${onlyOwnOnPlan(form) ? '選「不用另外擺道具」' : '把它拿掉'}` : ''}`;
  const ownTip = planOn && !writing && !onPlan && form.own.trim() ? '圖上還沒有放自備道具。要放到台上的話，按「回圖上改」加上去' : null;
  const say = error ?? (missing === 'work' ? '還沒寫作品名稱' : missing === 'own' ? '還沒寫自備道具是什麼' : missing === 'place' ? '還沒寫道具要放在哪裡' : null);

  return (
    <main class="plc peer">
      <header class="plc-head">
        <button type="button" class="plc-close" onClick={() => onDone(null)} disabled={busy}>
          <PeerIcon name="arrow" size={20} />
          回上一頁
        </button>
        <p>
          <strong>
            {short} {nick}
          </strong>
        </p>
      </header>
      <div role="status">
        {closed ? (
          <p class="plc-news">已經截止，現在改的存不進去，要改請找助教</p>
        ) : newer ? (
          <p class="plc-news">{newer.mine ? '你在另一台裝置' : newer.by}存了新的一份，你儲存的時候會再問要留哪一份</p>
        ) : closeAt !== null && closeAt - now < 3600_000 ? (
          <p class="plc-news">{deadlineDay(closeAt)} 截止，記得在那之前按儲存</p>
        ) : null}
      </div>
      {planOn && (
        <div class={`plc-step${step === 'plan' ? '' : ' off'}`}>
          <h1 ref={step === 'plan' ? title : undefined} tabIndex={-1}>
            {steps && <span>{steps}</span>}
            道具放在哪裡
          </h1>
          {wrote && (
            <div class="plc-wrote">
              <p>
                <strong>原本寫的</strong> {wrote}
              </p>
              <button type="button" class="link-btn" onClick={backToText}>
                用原本寫的
              </button>
            </div>
          )}
          <PlacePlan
            key={round}
            stage={cur.stage!}
            code={form.code ?? plan.current}
            title={`${short} ${nick}的道具擺位圖`}
            onChange={(c) => {
              const first = fresh.current;
              fresh.current = false;
              change({ code: c.code, lines: c.lines, place: '' }, { draft: !first });
            }}
            onFail={() => {
              setNoPlan(true);
              setStep((s) => (s === 'plan' ? 'text' : s));
            }}
          />
          <footer class="plc-foot">
            <p>{form.lines[0] ?? ''}</p>
            <button type="button" class="btn btn-solid btn-lg" disabled={writing} onClick={() => setStep('text')}>
              下一步
              <PeerIcon name="arrow" size={20} />
            </button>
          </footer>
        </div>
      )}
      {step === 'text' && (
        <form
          class="plc-step"
          onSubmit={(e) => {
            e.preventDefault();
            void save(base);
          }}
        >
          <div class="plc-page" ref={page}>
            <h1 ref={title} tabIndex={-1}>
              {steps && <span>{steps}</span>}
              作品名稱和道具
            </h1>
            <WorkField
              value={form.work}
              fromFile={cur.hint !== '' && !opened.saved?.work && form.work === cur.hint}
              missing={missing === 'work'}
              onInput={(work) => change({ work })}
              onSkip={() => {
                noWork.current = true;
                void save(base);
              }}
            />
            {writing ? (
              <Field id="plc-place" label="放在哪裡" hint="例如：電視在 LED 牆左前方、離牆 2 公尺，鏡頭架在電視上面" value={form.place} missing={missing === 'place'} rows={4} onInput={(text) => change({ place: text })} />
            ) : (
              <section class="plc-check">
                <h2>放在哪裡</h2>
                <PlaceList form={form} />
                {planOn ? (
                  <button type="button" class="btn btn-outline" onClick={() => setStep('plan')}>
                    回圖上改
                  </button>
                ) : (
                  <button type="button" class="btn btn-outline" onClick={() => change({ code: null, lines: [], place: placeLines(form).join('\n').slice(0, PLACEMENT_MAX) })}>
                    改用文字寫
                  </button>
                )}
              </section>
            )}
            {!planOn && cur.stage !== null && HAS_PREVIEW && (
              <div class="plc-half">
                {noPlan && <p>擺位圖沒有打開，{writing ? '用文字寫也可以' : '位置先保留原本的'}</p>}
                <button type="button" class="btn btn-outline" onClick={toPlan}>
                  {noPlan ? '再開一次圖' : '改在圖上擺'}
                </button>
              </div>
            )}
            <Field id="plc-own" label="自己帶的道具" hint={ownHint} tip={ownTip} value={form.own} missing={missing === 'own'} rows={3} onInput={(own) => change({ own })} />
            <Field id="plc-note" label="補充" hint="要請助教注意的事，例如需要插座、不能碰到水。沒有就留空" value={form.note} rows={2} onInput={(note) => change({ note })} />
          </div>
          <footer class="plc-foot">
            <p role={say ? 'alert' : undefined} class={say ? 'plc-error' : undefined}>
              {say ?? (closed ? '已經截止，要改請找助教' : '儲存後同組的人都看得到，也都可以改')}
            </p>
            <button type="submit" class="btn btn-solid btn-lg" disabled={busy || closed}>
              {busy ? '儲存中…' : '儲存'}
            </button>
          </footer>
        </form>
      )}
      {step === 'clash' && theirs && (
        <div class="plc-step">
          <div class="plc-page wide" ref={page}>
            <h1 ref={title} tabIndex={-1}>
              {theirs.mine ? '你在另一台裝置先存了一份' : `${theirs.by}在你填的時候先存了一份`}
            </h1>
            <p>你的還沒有存進去，選一份留下來</p>
            <div class="plc-two">
              <Version title={theirs.mine ? '已經存好的' : `${theirs.by}的`} at={theirs} form={theirs}>
                <button
                  type="button"
                  class="btn btn-lg btn-outline"
                  disabled={busy}
                  onClick={() => {
                    writeDraft(me, opened, null);
                    onDone(theirs.mine ? '留下已經存好的那一份' : `留下${theirs.by}的那一份`);
                  }}
                >
                  {theirs.mine ? '留下這一份' : `用${theirs.by}的`}
                </button>
              </Version>
              <Version title="你現在填的" form={mine}>
                <button
                  type="button"
                  class="btn btn-lg btn-solid"
                  disabled={busy || closed}
                  onClick={() => {
                    // 看過那一份、決定用自己的：就算這次沒送出去，草稿也記得是看過的
                    setBase(theirs.at);
                    change({ work: mine.work }, { draft: false });
                    keep(mine, theirs.at);
                    void save(theirs.at, mine);
                  }}
                >
                  {busy ? '儲存中…' : '換成我的'}
                </button>
              </Version>
            </div>
            {error && (
              <p class="plc-error" role="alert">
                {error}
              </p>
            )}
          </div>
        </div>
      )}
    </main>
  );
}

function Version({ title, at, form, children }: { title: string; at?: PlacementSaved; form: PlacementForm; children: ComponentChildren }) {
  return (
    <section class="plc-version">
      <h2>{title}</h2>
      {at && <p class="plc-small">{taipeiDateTime(at.at)} 儲存</p>}
      <PlacementAnswers form={form} />
      {children}
    </section>
  );
}

/** 作品名稱：一行，直接寫名字 */
function WorkField({ value, fromFile, missing, onInput, onSkip }: { value: string; /** 先幫他們帶入、還沒有人確認過 */ fromFile: boolean; missing: boolean; onInput: (text: string) => void; onSkip: () => void }) {
  const left = WORK_MAX - value.length;
  return (
    <div class={`peer-q${missing ? ' peer-q-missing' : ''}`}>
      <label class="peer-q-label" for="plc-work">
        作品名稱
        {missing && <span class="peer-q-tag">還沒寫</span>}
      </label>
      <p class="peer-q-note" id="plc-work-h">
        {fromFile ? '這是從你們交過的檔案帶入的，不對就直接改。網站、投影和短片都用這個名稱' : '網站、投影和短片都用這個名稱'}
      </p>
      <input
        id="plc-work"
        class="peer-text plc-line"
        type="text"
        maxLength={WORK_MAX}
        enterkeyhint="done"
        autocomplete="off"
        value={value}
        aria-describedby="plc-work-h plc-work-l"
        aria-invalid={missing ? true : undefined}
        onInput={(e) => onInput((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          // 鍵盤的「完成」只收鍵盤，不送出整份。229 是 Safari 用 Enter 選字（它這時已經不算在組字）
          if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        }}
      />
      <p class={`peer-left${left <= 0 ? ' peer-left-full' : ''}`} id="plc-work-l">
        {left <= 0 ? `最多 ${WORK_MAX} 字，已經滿了` : left <= 10 ? `還可以寫 ${left} 字` : ''}
      </p>
      {missing && (
        <div class="plc-half">
          <button type="button" class="btn btn-outline" onClick={onSkip}>
            還沒決定，先存道具
          </button>
        </div>
      )}
    </div>
  );
}

function Field({ id, label, hint, tip, value, rows, missing, onInput }: { id: string; label: string; hint: string; /** 和圖上對不起來的地方 */ tip?: string | null; value: string; rows: number; missing?: boolean; onInput: (text: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // 跟著內容長高，手機上不用在小框框裡捲
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 量高度時頁面會先變短、捲動位置被拉回去：量完放回原位
    const page = el.closest('.plc-page');
    const top = page?.scrollTop ?? 0;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 4}px`;
    if (page) page.scrollTop = top;
  }, [value]);
  const left = PLACEMENT_MAX - value.length;
  return (
    <div class={`peer-q${missing ? ' peer-q-missing' : ''}`}>
      <label class="peer-q-label" for={id}>
        {label}
        {missing && <span class="peer-q-tag">還沒寫</span>}
      </label>
      <p class="peer-q-note" id={`${id}-h`}>
        {hint}
      </p>
      <textarea ref={ref} id={id} class="peer-text plc-text" rows={rows} maxLength={PLACEMENT_MAX} value={value} aria-describedby={`${id}-h${tip ? ` ${id}-t` : ''} ${id}-l`} aria-invalid={missing ? true : undefined} onInput={(e) => onInput((e.target as HTMLTextAreaElement).value)} />
      <p class={`peer-left${left <= 0 ? ' peer-left-full' : ''}`} id={`${id}-l`}>
        {left <= 0 ? `最多 ${PLACEMENT_MAX} 字，已經滿了` : left <= 50 ? `還可以寫 ${left} 字` : ''}
      </p>
      {tip && (
        <p class="plc-tip" id={`${id}-t`}>
          {tip}
        </p>
      )}
    </div>
  );
}

/** 「儲存好了」只唸一次，換頁就清掉 */
export function useSay(): [string | null, (s: string | null) => void] {
  const [say, setSay] = useState<string | null>(null);
  useEffect(() => {
    if (!say) return;
    const t = setTimeout(() => setSay(null), 6000);
    return () => clearTimeout(t);
  }, [say]);
  return [say, setSay];
}
