// 頒獎時大螢幕上的獎項主視覺，和 LED 牆的得獎影片。
// 業師在台上拆信封、唸出得獎組的時候，大螢幕只有獎項主視覺（資料裡也沒有得獎組）；
// 唸完後台按「公布」，LED 牆直接全螢幕播得獎組的影片，播完才換成得獎畫面。股神獎是個人獎，沒有影片，直接顯示名字。
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { filmOfGroup } from '../../shared/films.ts';
import { AWARD_LABEL, type AwardId, type AwardScene, type Stage } from '../../shared/types.ts';
import angel from '../assets/awards/angel.webp';
import drumUrl from '../assets/awards/drum.mp3';
import fanfareUrl from '../assets/awards/fanfare.mp3';
import rocket from '../assets/awards/rocket.webp';
import stockgod from '../assets/awards/stockgod.webp';
import { useFilms, type Film } from './films.ts';
import { useLedHost } from './led.ts';

const ART: Record<AwardId, string> = { angel, rocket, stockgod };

/** 獎項主視覺（2:1，VSAI 和跨域共用） */
export function AwardArt({ award }: { award: AwardId }) {
  return (
    <main class="award-art">
      <img src={ART[award]} alt={`頒獎：${AWARD_LABEL[award]}`} decoding="sync" />
    </main>
  );
}

/** 頒獎一開始就把三張圖抓好 */
export function usePreloadAwardArt() {
  useEffect(() => {
    for (const src of Object.values(ART)) new Image().src = src;
  }, []);
}

/** 影片的最後一格停多久，再換成得獎畫面 */
const HOLD_MS = 1500;
/** 影片卡住不動這麼久就不等了 */
const STUCK_MS = 6000;

/** 這一步要公布的是哪個獎；還沒有得獎組、還不能公布時是 null */
function shown(scene: AwardScene): { award: AwardId; films: string[] } | null {
  if (scene.kind === 'stockgod') return scene.hidden || scene.winners.length === 0 ? null : { award: 'stockgod', films: [] };
  if (scene.kind !== 'angel' && scene.kind !== 'rocket') return null;
  if (scene.groups.length === 0) return null;
  return { award: scene.kind, films: scene.groups.flatMap((g) => filmOfGroup(scene.course, g.group) ?? []) };
}

/** 這個視窗點過了沒。Esc、Shift 這些鍵瀏覽器不算，那時候硬把聲音打開，影片會停住 */
const clicked = () => navigator.userActivation?.hasBeenActive ?? true;

interface Run {
  films: Film[];
  i: number;
  /** 重播時加一，同一支才會從頭開始 */
  n: number;
}

/** 包在 LED 牆的畫面外面。on：現在放的是頒獎（場控沒有固定成別的畫面） */
export function LedShow({ stage, on, children }: { stage: Stage | null; on: boolean; children: ComponentChildren }) {
  const films = useFilms();
  const [, redraw] = useState(0);
  const draw = () => redraw((n) => n + 1);
  const [sound, setSound] = useState(clicked);
  const [trial, setTrial] = useState<Film | null>(null);
  const { drum, drumOn, playDrum, stopDrum, fanfare } = useSounds(stage?.mode === 'awards', setSound);

  const scene = on && stage?.mode === 'awards' ? stage.scene : null;
  const now = scene && shown(scene);
  const key = scene && stage ? `${stage.step}:${scene.label}:${now ? 1 : 0}` : null;
  // 這個視窗上一次看到的那一步。剛打開、重新整理時是空的，直接看得獎畫面，不會突然播影片
  const seen = useRef<{ step: number; key: string; waiting: AwardId | null } | null>(null);
  const run = useRef<Run | null>(null);
  /** 播到一半就被按到別步的：按「上一步」回來要從頭播 */
  const cut = useRef(new Set<string>());
  const blare = useRef(false);

  const list = now && films ? now.films.flatMap((k) => films.get(k) ?? []) : [];
  if (key === null) run.current = null;
  else if (seen.current?.key !== key && scene && stage) {
    const before = seen.current;
    if (before && run.current) cut.current.add(before.key);
    // 往前走到公布的這一步（斷線漏看了前一步也算），或停在這一步才選得獎組
    const fresh = !!now && !!before && (before.step < stage.step || before.waiting === now.award);
    const resume = cut.current.delete(key);
    run.current = (fresh || resume) && list.length > 0 ? { films: list, i: 0, n: 0 } : null;
    blare.current = fresh && !run.current;
    seen.current = { step: stage.step, key, waiting: scene.kind === 'envelope' ? scene.award : scene.kind === 'angel' && !now ? 'angel' : null };
  }
  useEffect(() => {
    stopDrum();
    if (blare.current) fanfare();
    blare.current = false;
  }, [key]);
  // 頒獎開始就不再試播
  const awards = stage?.mode === 'awards';
  useEffect(() => {
    if (awards) setTrial(null);
  }, [awards]);

  const film = run.current ? run.current.films[run.current.i]! : awards ? null : trial;
  const again = !!now && list.length > 0;
  useLedHost({ step: scene && stage ? stage.step : null, sound, drum: drumOn, film: film?.key ?? null, trial: film !== null && !run.current, again }, (a) => {
    if (a.ask === 'drum' && scene?.kind === 'envelope') playDrum();
    if (a.ask === 'hush') stopDrum();
    if (a.ask === 'skip') {
      run.current = null;
      setTrial(null);
    }
    if (a.ask === 'again' && again) run.current = { films: list, i: 0, n: (run.current?.n ?? 0) + 1 };
    if (a.ask === 'try' && !awards) setTrial(films?.get(a.film) ?? null);
    draw();
  });
  // 在這個視窗點過一下，瀏覽器才准它出聲
  useEffect(() => {
    const ok = () => clicked() && setSound(true);
    window.addEventListener('pointerup', ok);
    window.addEventListener('keyup', ok);
    return () => {
      window.removeEventListener('pointerup', ok);
      window.removeEventListener('keyup', ok);
    };
  }, []);

  const next = () => {
    const r = run.current;
    // 同分的幾組照順序一支接一支
    if (r) run.current = r.i + 1 < r.films.length ? { ...r, i: r.i + 1 } : null;
    else setTrial(null);
    draw();
  };
  return (
    <>
      {film ? <FilmView key={`${film.key}:${run.current?.i}:${run.current?.n}`} film={film} award={now?.award ?? null} onDone={next} onBlocked={() => setSound(false)} /> : children}
      {drum}
    </>
  );
}

function FilmView({ film, award, onDone, onBlocked }: { film: Film; award: AwardId | null; onDone: () => void; onBlocked: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const v = ref.current!;
    const url = URL.createObjectURL(film.file);
    let over = false;
    let hold: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      if (over) return;
      over = true;
      onDone();
    };
    v.onplaying = () => setOn(true);
    v.onended = () => (hold = setTimeout(done, HOLD_MS));
    v.onerror = done;
    v.src = url;
    v.play().catch((e: Error) => {
      if (over || (e.name !== 'NotAllowedError' && e.name !== 'AbortError')) return;
      // 還不准出聲：先靜音播，在這個視窗點一下聲音就出來
      onBlocked();
      v.muted = true;
      v.play().catch(() => undefined);
    });
    let last = -1;
    let at = Date.now();
    const watch = setInterval(() => {
      if (v.currentTime !== last || v.ended) {
        last = v.currentTime;
        at = Date.now();
      } else if (Date.now() - at > STUCK_MS) done();
    }, 500);
    const loud = () => void (clicked() && (v.muted = false));
    window.addEventListener('pointerup', loud);
    window.addEventListener('keyup', loud);
    return () => {
      over = true;
      clearTimeout(hold);
      clearInterval(watch);
      window.removeEventListener('pointerup', loud);
      window.removeEventListener('keyup', loud);
      v.onplaying = v.onended = v.onerror = null;
      v.pause();
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(url);
    };
  }, []);
  return (
    <main class="film">
      {award && !on && <AwardArt award={award} />}
      <video ref={ref} class={on ? 'on' : undefined} aria-label="得獎影片" playsInline disablePictureInPicture />
    </main>
  );
}

/** 拆信封的鼓聲（循環，到公布時漸弱停掉）和揭曉號角 */
function useSounds(load: boolean, setSound: (ok: boolean) => void) {
  const drumRef = useRef<HTMLAudioElement>(null);
  const hornRef = useRef<HTMLAudioElement>(null);
  const fade = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const [drumOn, setDrumOn] = useState(false);
  useEffect(() => () => clearInterval(fade.current), []);
  const start = (a: HTMLAudioElement | null) => {
    if (!a) return Promise.reject(new Error());
    a.volume = 1;
    a.currentTime = 0;
    return a.play().then(
      () => undefined,
      (e: Error) => {
        if (e.name === 'NotAllowedError') setSound(false);
        throw e;
      },
    );
  };
  return {
    drumOn,
    playDrum: () => {
      clearInterval(fade.current);
      setDrumOn(true);
      start(drumRef.current).catch(() => setDrumOn(false));
    },
    stopDrum: () => {
      const a = drumRef.current;
      setDrumOn(false);
      clearInterval(fade.current);
      if (!a || a.paused) return;
      fade.current = setInterval(() => {
        a.volume = Math.max(0, a.volume - 0.1);
        if (a.volume > 0) return;
        clearInterval(fade.current);
        a.pause();
      }, 50);
    },
    fanfare: () => void start(hornRef.current).catch(() => undefined),
    drum: load ? (
      <>
        <audio ref={drumRef} src={drumUrl} preload="auto" loop />
        <audio ref={hornRef} src={fanfareUrl} preload="auto" />
      </>
    ) : null,
  };
}
