// 場控台的「得獎影片」：選一次，存在這台電腦（src/ui/films.ts）。頒獎時 LED 牆自己播得獎那一組的。
import { useRef, useState } from 'preact/hooks';
import { filmOfFile, filmOfGroup } from '../../shared/films.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import { COURSE_IDS, courseLabel, type PublicState } from '../../shared/types.ts';
import { clearFilms, saveFilm, useFilms, type Film } from '../ui/films.ts';
import type { LedAsk, LedState } from '../ui/led.ts';
import { SoundNote } from '../ui/LedCues.tsx';

const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

export function FilmsCard({ pub, led, ask }: { pub: PublicState; led: LedState | null; ask: (a: LedAsk) => void }) {
  const films = useFilms();
  const pick = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const [asking, setAsking] = useState(false);

  async function add(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length === 0) return;
    const out: string[] = [];
    // 同一組有好幾個檔案時，用最大的那個（預覽檔比較小）
    const todo = new Map<string, File>();
    for (const f of files) {
      const key = filmOfFile(f.name);
      if (!key) out.push(`「${f.name}」看不出是哪一組，沒有存。檔名要像 vsai-3.mp4、kuayu-7.mp4，或有「VSAI 第三組」「跨域第七組」`);
      else if ((todo.get(key)?.size ?? 0) < f.size) todo.set(key, f);
    }
    let n = 0;
    for (const [key, file] of todo) {
      setBusy(`正在存第 ${++n} / ${todo.size} 支`);
      try {
        await saveFilm(key, file);
      } catch (e) {
        const why = (e as Error | null)?.name === 'QuotaExceededError' ? '這台電腦的空間不夠' : (e as Error | null)?.message === 'unplayable' ? '這個瀏覽器播不出來' : '沒有存成功，不要用無痕視窗，再試一次';
        out.push(`「${file.name}」${why}`);
      }
    }
    setBusy('');
    setNotes(out);
  }

  const rows = COURSE_IDS.map((c) => ({
    course: c,
    groups: pub.courses[c].groups.map((g) => {
      const key = filmOfGroup(c, g.id);
      return { id: g.id, key, film: key ? (films?.get(key) ?? null) : null };
    }),
  })).filter((r) => r.groups.length > 0);
  const all = rows.flatMap((r) => r.groups);
  const have = all.filter((g) => g.film).length;
  const ready = all.length > 0 && have === all.length;
  const awards = pub.stage.mode === 'awards';
  const total = [...(films?.values() ?? [])].reduce((n, f) => n + f.size, 0);
  return (
    <section class="console-card console-films" aria-labelledby="films">
      <div class="console-title">
        <h2 id="films">得獎影片</h2>
        {films && <span class={`console-open${ready ? ' on' : ''}`}>{ready ? '全部放好了' : `還缺 ${all.length - have} 組`}</span>}
      </div>
      <p class="console-note">
        後台按「公布」，LED 牆就直接播得獎那一組的影片。先在這裡選一次，影片只存在這台電腦，不會上傳。沒有影片的組會直接看到得獎畫面
      </p>
      {/^Apple/.test(navigator.vendor) && <p class="led-mute">Safari 不讓影片自動出聲，接 LED 牆的電腦請用 Chrome 或 Edge 打開這一頁，影片也在那裡選</p>}
      {led && <SoundNote led={led} />}
      <div class="films">
        {rows.map((r) => (
          <div key={r.course}>
            <h3>{courseLabel(r.course)}</h3>
            <ul>
              {r.groups.map((g) => (
                <Row key={g.id} id={g.id} film={g.film} led={led} ask={ask} awards={awards} />
              ))}
            </ul>
          </div>
        ))}
      </div>
      {notes.length > 0 && (
        <ul class="films-bad" role="alert">
          {notes.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      )}
      <input ref={pick} type="file" accept="video/*,.mp4,.mov,.webm" multiple hidden onChange={(e) => void add(e.currentTarget)} />
      <button type="button" class={`console-go${ready ? ' quiet' : ''}`} disabled={busy !== '' || films === null} onClick={() => pick.current?.click()}>
        {busy || (have ? '換影片、補影片' : '選影片檔（可以一次全選）')}
      </button>
      {total > 0 && !busy && (
        <p class="films-clear">
          用了這台電腦 {size(total)}
          {asking ? (
            <>
              <button type="button" onClick={() => (setAsking(false), void clearFilms())}>
                確定，全部刪掉
              </button>
              <button type="button" onClick={() => setAsking(false)}>
                先不要
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setAsking(true)}>
              活動結束後，刪掉這台電腦上的影片
            </button>
          )}
        </p>
      )}
    </section>
  );
}

function Row({ id, film, led, ask, awards }: { id: string; film: Film | null; led: LedState | null; ask: (a: LedAsk) => void; awards: boolean }) {
  const { short, nick } = splitGroupLabel(id);
  const on = !!film && !!led?.trial && led.film === film.key;
  return (
    <li class={film ? undefined : 'none'}>
      <span class="films-who">
        {short} {nick}
        {film && <small>{film.name}</small>}
      </span>
      <span class="films-len">
        {film ? time(film.seconds) : '還沒有影片'}
      </span>
      {film && led && !awards && (
        <button type="button" aria-label={on ? '停止試播' : `試播${short} ${nick}`} onClick={() => ask(on ? { ask: 'skip' } : { ask: 'try', film: film.key })}>
          {on ? '停' : '試播'}
        </button>
      )}
    </li>
  );
}
