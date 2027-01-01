// 頒獎的信封：業師在台上拆信封、唸出得獎組的時候，大螢幕只有封好的信封（資料裡也沒有得獎組）。
// 助教按「公布」才拆開，抽出得獎卡片，停一下再換成得獎組的作品畫面。
// 圖和動畫是設計好的（assets/envelope、styles/envelope.css），和紙本的信封、卡片長得一樣。
import { useEffect, useState } from 'preact/hooks';
import { breakName, nameSize, wide } from '../../shared/envelope.ts';
import { AWARD_LABEL, type AwardId, type CourseId } from '../../shared/types.ts';
import { CARD_MS } from './motion.ts';

const files = import.meta.glob<string>('../assets/envelope/*.svg', { eager: true, query: '?url', import: 'default' });
const art = (name: string): string => files[`../assets/envelope/${name}.svg`]!;

const COURSE: Record<CourseId, { cls: 'vsai' | 'cross'; name: string; sub: string }> = {
  wed: { cls: 'vsai', name: 'VSAI', sub: '互動機台原型實戰' },
  thu: { cls: 'cross', name: '跨域', sub: '數位製作實務' },
};
/** name：信封上印的短名；w：小雞的寬 */
const AWARD: Record<AwardId, { file: string; name: string; w: number }> = {
  angel: { file: 'hatch-angel', name: '天使投資獎', w: 168 },
  rocket: { file: 'hatch-rocket', name: '一飛沖天獎', w: 120 },
  stockgod: { file: 'hatch-stock', name: '股神獎', w: 168 },
};

/** 卡片上的得獎人。group：第幾組；name：組名（quote：加「」，單獨一個「組」才不像打錯字），股神獎是人名 */
export interface CardWinner {
  group: string;
  name: string;
  quote?: boolean;
  work?: string;
  people?: string;
}

/** 這個視窗剛剛停在哪一個封好的信封 */
let sealed: string | null = null;
const keyOf = (c: CourseId, a: AwardId) => `${c}:${a}`;

/**
 * 卡片看完了沒。剛剛停在這個信封、接著公布，才播拆信封；
 * 重新整理、按上一步回來、沒有得獎組：直接看結果
 */
export function useCardDone(course: CourseId, award: AwardId, has: boolean): boolean {
  const [done, setDone] = useState(() => !has || sealed !== keyOf(course, award));
  useEffect(() => {
    if (done) return;
    sealed = null;
    const id = setTimeout(() => setDone(true), CARD_MS);
    return () => clearTimeout(id);
  }, []);
  return done;
}

/** 頒獎一開始就把圖和字型抓好，走到信封那一步才不會慢慢跑出來。names：所有組的組名（只抓得獎組的會看得出是誰） */
export function usePreloadEnvelope(names: string) {
  useEffect(() => {
    for (const src of Object.values(files)) new Image().src = src;
    for (const font of ["400 20px 'Cubic 11'", "400 20px 'Noto Sans TC'", "500 20px 'Noto Sans TC'", "700 20px 'Noto Sans TC'"])
      document.fonts?.load(font, `得獎的是「」、${names}`).catch(() => undefined);
  }, []);
}

const BITS = Array.from({ length: 16 }, (_, i) => {
  const t = ((i + 0.5) / 16) * Math.PI;
  const d = 95 + ((i * 37) % 50);
  return {
    color: ['', ' rv-y', '', ' rv-o'][i % 4],
    style: {
      '--s': `${2 + ((i * 7) % 4)}`,
      '--x': `${Math.round(-Math.cos(t) * d * 1.5)}`,
      '--y': `${Math.round(-Math.sin(t) * d)}`,
      '--r': `${(i % 2 ? 1 : -1) * 180}deg`,
    },
  };
});

/** winners：公布以後才有，沒有就是封好的信封 */
export function EnvelopeView({ course, award, winners = [] }: { course: CourseId; award: AwardId; winners?: CardWinner[] }) {
  const open = winners.length > 0;
  useEffect(() => {
    if (!open) sealed = keyOf(course, award);
  }, [open, course, award]);
  const c = COURSE[course];
  const a = AWARD[award];
  return (
    <main class={`rv rv-${c.cls}${open ? ' rv-open' : ''}`}>
      <div class="rv-set" style={{ '--teeth': `url("${art(`bg-teeth-${c.cls}`)}")` }}>
        <div class="rv-ground" />
        <img class="rv-rings" src={art('bg-rings')} alt="" />
        <img class="rv-rings" src={art('bg-rings')} alt="" />
        <div class="rv-env rv-back" aria-hidden="true">
          <img class="rv-flap-in" src={art('flap-inside')} alt="" />
          <img src={art('envelope-inside')} alt="" />
        </div>
        <div class="rv-card">
          <div class="rv-face rv-bk">
            <img src={art(`cardback-${c.cls}`)} alt="" />
          </div>
          <div class="rv-face rv-win">
            <img src={art(`card-${c.cls}`)} alt="" />
            {open && <CardText course={c.name} winners={winners} />}
            <div class="rv-foot">{AWARD_LABEL[award]}</div>
          </div>
        </div>
        <div class="rv-env rv-front">
          <div class="rv-den">
            <img class="rv-hatch" style={{ '--w': `${a.w}` }} src={art(a.file)} alt="" />
          </div>
          <img class="rv-pocket" src={art('pocket')} alt="" />
          <h1 class={`rv-t rv-award${a.name.length < 4 ? ' rv-short' : ''}`}>{a.name}</h1>
          <div class="rv-flap">
            <img src={art(`flap-${c.cls}`)} alt="" />
            <div class="rv-t rv-course">{c.name}</div>
            <div class="rv-t rv-sub">{c.sub}</div>
          </div>
        </div>
        {BITS.map((b, i) => (
          <i key={i} class={`rv-bit${b.color}`} style={b.style} aria-hidden="true" />
        ))}
      </div>
    </main>
  );
}

/** 同分最多列 6 個，後面接著的畫面會寫共幾個並列 */
const TIE_MAX = 6;
/** 這一行字（mm 是字級）要幾行 */
const rows = (text: string, mm: number) => (wide(text) * mm > 178 ? 2 : 1);

function CardText({ course, winners }: { course: string; winners: CardWinner[] }) {
  const one = winners.length === 1 ? winners[0]! : null;
  return (
    <>
      <div class="rv-head">
        得獎的是<span class="rv-chip">{one ? `${course} ${one.group}` : course}</span>
      </div>
      {one ? <One winner={one} /> : <Ties winners={winners.slice(0, TIE_MAX)} />}
    </>
  );
}

function One({ winner: { name, quote, work, people } }: { winner: CardWinner }) {
  const h = 76 - (work ? 3 + 10.8 * rows(work, 8) : 0) - (people ? 3 + 8.8 * rows(people, 6.5) : 0);
  const text = breakName(quote ? `「${name}」` : name, 180, h);
  return (
    <div class="rv-who">
      <Name text={text} size={nameSize(text, 180, h)} quote={quote} />
      {work && <div class="rv-info">{work}</div>}
      {people && <div class="rv-info rv-people">{people}</div>}
    </div>
  );
}

function Ties({ winners }: { winners: CardWinner[] }) {
  // 一組一列，字一樣大；很長的名字分兩行，再放不下就是 …
  const n = winners.length;
  const h = Math.min(27, (76 - (n > 4 ? 1.5 : 5) * (n - 1)) / n);
  const names = winners.map((w) => breakName(w.name, 135, h));
  const size = Math.min(...names.map((t) => nameSize(t, 135, h)));
  return (
    <div class={`rv-who rv-ties${n > 4 ? ' rv-many' : ''}`}>
      {winners.map((w, i) => (
        <div key={i} class="rv-tie">
          <span class="rv-chip">{w.group}</span>
          <Name text={names[i]!} size={size} />
        </div>
      ))}
    </div>
  );
}

/** 英文和數字不要縮字距，不然會黏在一起 */
function Name({ text, size, quote = false }: { text: string; size: number; quote?: boolean }) {
  return (
    <div class={`rv-name${quote ? ' rv-quote' : ''}`} style={{ '--size': `${size}` }}>
      {text.split(/([!-~]+)/).map((t, i) =>
        i % 2 ? (
          <span key={i} class="rv-latin">
            {t}
          </span>
        ) : (
          t
        ),
      )}
    </div>
  );
}
