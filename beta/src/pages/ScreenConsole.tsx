// 場控台（/screen/）：同一台電腦接 LED 牆和電視，在這裡打開兩個視窗、選各自要放什麼。
// 不用登入：只決定這台電腦上的視窗放哪一種公開畫面，不會動到盤況、評分或頒獎。
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { clockTime } from '../../shared/format.ts';
import { canGuide } from '../../shared/guide.ts';
import { contentOf, CONTENT_NAME, SCREEN_NAME, SCREENS, SHOW_NAME, SHOWS, type ScreenId } from '../../shared/screens.ts';
import { courseLabel } from '../../shared/types.ts';
import { useLive, useNow, type Live } from '../api.ts';
import { ConnectionDot, Logo, PhaseBadge, useToast } from '../ui/common.tsx';
import { GuidePicker } from '../ui/GuidePicker.tsx';
import { useLed } from '../ui/led.ts';
import { LedCues } from '../ui/LedCues.tsx';
import { GUIDE_ON, openScreens, useGuide, useOpenScreens, useShow } from '../ui/screens.ts';
import { breakInfo } from './Screen.tsx';
import { FilmsCard } from './ScreenFilms.tsx';

/** 示範版在沙盒裡，不能另外開視窗：直接在這一頁換過去 */
const DEMO = import.meta.env.MODE === 'demo';

const AUTO_NOTE: Record<ScreenId, string> = {
  led: '平常放主視覺，中場倒數和頒獎會自己換',
  tv: '平常放投資即時，中場的 3D 場景和頒獎會自己換',
};
/** 視窗的大小照螢幕的比例：LED 牆 2:1、電視 16:9 */
const SIZE: Record<ScreenId, string> = { led: 'width=1200,height=600', tv: 'width=1200,height=675' };

export function ScreenConsole({ onPick }: { onPick: (id: ScreenId) => void }) {
  const live = useLive({ intervalMs: 1000 });
  const now = useNow(live.offset, 1000);
  const open = useOpenScreens();
  const toast = useToast();
  const [led, ask] = useLed();
  const guide = useGuide(live.pub);
  useEffect(() => {
    document.title = '場控台｜這個殼以！';
  }, []);

  async function show(id: ScreenId) {
    if (DEMO) return onPick(id);
    // 已經開著的只叫到前面，不重新載入（正在投影，不能閃一下）
    const win = window.open('', `lab-${id}`, `popup,${SIZE[id]}`);
    if (!win) return toast.show('瀏覽器擋住了新視窗，請在網址列允許彈出式視窗', 'error');
    const url = new URL(`?${id}`, location.href).href;
    let at = '';
    try {
      at = win.location.href;
    } catch {
      // 斷線時的錯誤頁：讀不到網址，下面重新載入
    }
    // 拿到空白視窗，可是那個畫面明明開著：是別的場控台分頁打開的，這裡叫不到它，也不要再開第二個
    if (at === 'about:blank' && (await openScreens())?.[id]) {
      win.close();
      return toast.show(`${SCREEN_NAME[id]}的視窗已經開著，請從工作列切換過去`);
    }
    if (at !== url) win.location.href = url;
    win.focus();
  }

  const pc = live.pub?.courses[live.pub.active];
  return (
    <div class="console">
      <header class="console-head">
        <Logo tone="white" size={36} wordmark={false} />
        <h1>場控台</h1>
        {pc && (
          <p class="console-phase">
            <span>{courseLabel(pc.course)}</span>
            <PhaseBadge phase={pc.phase} remainingMs={pc.darkEndsAt ? pc.darkEndsAt - now : undefined} />
          </p>
        )}
        <span class="console-clock">{clockTime(now)}</span>
        <ConnectionDot connected={live.connected} />
      </header>
      <main class="console-main">
        {SCREENS.map((id) => (
          <ScreenCard key={id} id={id} live={live} now={now} open={open?.[id] ?? null} onOpen={() => void show(id)}>
            {id === 'led' && live.pub && <LedCues stage={live.pub.stage} led={led} ask={ask} btn="console-go quiet" />}
          </ScreenCard>
        ))}
        {GUIDE_ON && live.pub && canGuide(live.pub) && (
          <section class="console-card console-films" aria-labelledby="console-guide">
            <div class="console-title">
              <h2 id="console-guide">投資說明</h2>
              <span class="console-note">LED 牆和電視會一起換頁，鍵盤 ← → 也可以，開盤時自動收起來</span>
            </div>
            <GuidePicker page={guide.page} btn="console-go quiet" pick={guide.pick} />
          </section>
        )}
        {!DEMO && live.pub && <FilmsCard pub={live.pub} led={led} ask={ask} />}
      </main>
      {!DEMO && (
        <footer class="console-foot">
          <p>第一次用：打開視窗，拖到那個螢幕，再按視窗裡的「全螢幕」。這一頁留在自己的螢幕上</p>
          <p>用 Chrome 或 Edge，這台電腦的螢幕休眠和螢幕保護程式要先關掉</p>
          <p>
            螢幕接在別台電腦：在那台打開 <a href="?led">LED 牆</a> 或 <a href="?tv">電視</a>，得獎影片也要在那台選
          </p>
        </footer>
      )}
      {toast.node}
    </div>
  );
}

function ScreenCard({ id, live, now, open, onOpen, children }: { id: ScreenId; live: Live; now: number; open: boolean | null; onOpen: () => void; children?: ComponentChildren }) {
  const { mode } = useGuide(live.pub);
  const [show, setShow] = useShow(id, mode);
  const content = live.pub && mode && contentOf(id, show, mode, breakInfo(live.pub, live.pub.active, now) !== null);
  const title = `screen-${id}`;
  return (
    <section class="console-card" aria-labelledby={title}>
      <div class="console-title">
        <h2 id={title}>{SCREEN_NAME[id]}</h2>
        {open !== null && !DEMO && <span class={`console-open${open ? ' on' : ''}`}>{open ? '視窗開著' : '視窗還沒打開'}</span>}
      </div>
      <p class="console-now" role="status">
        <span>現在放</span>
        <strong>{content ? CONTENT_NAME[content] : '連線中…'}</strong>
      </p>
      {children}
      <fieldset class="console-pick">
        <legend>{show === 'auto' ? AUTO_NOTE[id] : '固定放這個，投資說明、頒獎或總結開始時會換回跟著流程'}</legend>
        {SHOWS.map((s) => (
          <label key={s} class={show === s ? 'on' : undefined}>
            <input type="radio" name={title} checked={show === s} onChange={() => setShow(s)} />
            {SHOW_NAME[s]}
          </label>
        ))}
      </fieldset>
      <button type="button" class={`console-go${open ? ' quiet' : ''}`} onClick={onOpen}>
        {DEMO ? '在這裡看' : open ? '把視窗叫到前面' : '打開視窗'}
      </button>
    </section>
  );
}
