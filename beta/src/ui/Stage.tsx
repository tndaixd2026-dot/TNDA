// 大螢幕舞台：頒獎（一步一步揭曉）與業師總結投影片。由管理員頁按「下一步」切換。
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { wan } from '../../shared/format.ts';
import { splitGroupLabel } from '../../shared/roster.ts';
import { AWARD_LABEL, courseLabel, type AwardScene, type CourseId, type GroupShowcase, type PublicState, type SlideScene } from '../../shared/types.ts';
import { rpc } from '../api.ts';
import { THEME, ThemeTag, groupIndexMap, pad2 } from './common.tsx';
import { EnvelopeView, useCardDone, usePreloadEnvelope, type CardWinner } from './Envelope.tsx';
import { GroupShowcaseCard, usePreloadCovers } from './Showcase.tsx';
import { Sparkle, Wan } from './y2k.tsx';

/** 「第4組 雨聲電台」：台下記得的是作品名 */
function fullNames(groups: string[]): string {
  return groups
    .map((g) => {
      const { short, nick } = splitGroupLabel(g);
      return nick ? `${short} ${nick}` : short;
    })
    .join('、');
}

const MULT_TEXT: Record<number, string> = { 1: '一飛沖天獎', 2: '第 2 名', 3: '第 3 名' };

/** 灑星星：揭曉時從中間往外噴 */
function Burst({ count = 18 }: { count?: number }) {
  return (
    <div class="burst" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => {
        const angle = (i / count) * Math.PI * 2;
        const dist = 30 + (i % 3) * 12;
        return (
          <Sparkle
            key={i}
            class="burst-star"
            size={`${2 + (i % 4)}rem`}
            color={i % 3 === 0 ? '#fff' : i % 3 === 1 ? 'var(--tnda-orange)' : '#000'}
            style={{
              '--dx': `${Math.cos(angle) * dist}vw`,
              '--dy': `${Math.sin(angle) * dist * 0.6}vh`,
              animationDelay: `${(i % 6) * 40}ms`,
            }}
          />
        );
      })}
    </div>
  );
}

export function AwardsView({ scene, pub }: { scene: AwardScene; pub: PublicState }) {
  // 先把這一場的封面抓好
  const pc = 'course' in scene ? pub.courses[scene.course] : undefined;
  usePreloadCovers(pc);
  usePreloadEnvelope(
    Object.values(pub.courses)
      .flatMap((c) => c.groups.map((g) => g.id))
      .join(''),
  );
  switch (scene.kind) {
    case 'title':
      return (
        <main class="stage stage-title">
          <Sparkle class="stage-spark s1" size="7rem" color="#fff" />
          <Sparkle class="stage-spark s2" size="3.5rem" color="#000" />
          <Sparkle class="stage-spark s3" size="5rem" color="#fff" />
          <ThemeTag size="lg" />
          <h1 class="stage-hero">
            <span class="display">Awards</span>
            <span class="stage-hero-zh">頒獎典禮</span>
          </h1>
          <p class="stage-lead">一飛沖天獎 · 股神獎 · TNDA 天使投資獎</p>
        </main>
      );
    case 'intro':
      return (
        <main class="stage stage-intro">
          <div class="stage-kicker">結果揭曉</div>
          <h1 class="stage-course">{courseLabel(scene.course)}</h1>
          <div class="stage-facts">
            <span>
              <strong>{scene.groups}</strong> 組
            </span>
            <span>
              <strong>{scene.investors}</strong> 人投資
            </span>
          </div>
          <p class="stage-lead">先頒天使投資獎 →</p>
        </main>
      );
    case 'envelope':
      return <EnvelopeView key={`${scene.course}:${scene.award}`} course={scene.course} award={scene.award} />;
    case 'podium':
    case 'rocket':
      if (scene.hidden) return <AwaitReveal course={scene.course} title="一飛沖天獎" />;
      return <PodiumView scene={scene} pub={pub} />;
    case 'stockgod':
      if (scene.hidden) return <AwaitReveal course={scene.course} title="股神獎" />;
      return <GodView scene={scene} />;
    case 'angel':
      // 停在這一步時才選得獎組別：換 key 重新掛載，信封才會照常打開
      return <AngelView key={scene.groups.length > 0 ? 'set' : 'wait'} scene={scene} pub={pub} />;
    case 'finale':
      return (
        <main class="stage stage-finale">
          <Sparkle class="stage-spark s1" size="6rem" color="#fff" />
          <Sparkle class="stage-spark s3" size="4rem" color="#000" />
          <h1 class="stage-hero">
            <span class="display">Congrats</span>
            <span class="stage-hero-zh">恭喜所有組別</span>
          </h1>
          <div class="finale-grid">
            {scene.courses.map((c) => (
              <div class="finale-card" key={c.course}>
                <div class="finale-course">{courseLabel(c.course)}</div>
                <div class="finale-line">
                  <span class="finale-label">一飛沖天</span>
                  {fullNames(c.rocket)}
                </div>
                <div class="finale-line">
                  <span class="finale-label">股神</span>
                  {c.stockGods.length ? c.stockGods.map((g) => g.name).join('、') : '從缺'}
                </div>
                {c.angel?.length > 0 && (
                  <div class="finale-line">
                    <span class="finale-label">天使投資</span>
                    {fullNames(c.angel)}
                  </div>
                )}
              </div>
            ))}
          </div>
        </main>
      );
    default:
      return null;
  }
}

/** 得獎卡片：第幾組、組名、作品名稱、組員 */
const groupCard = (g: { group: string } & GroupShowcase): CardWinner => {
  const { short, nick } = splitGroupLabel(g.group);
  return { group: short, name: nick || short, quote: !!nick, work: g.work, people: g.memberNames.join('、') };
};
const godCard = (w: { name: string; group: string }): CardWinner => {
  const { short, nick } = splitGroupLabel(w.group);
  return { group: short, name: w.name, work: nick };
};

/** 這一場還沒揭曉（頒獎中途有場次封盤或取消封盤）：不露出結果，等管理員按下一步 */
function AwaitReveal({ course, title }: { course: CourseId; title: string }) {
  return (
    <main class="stage stage-angel stage-angel-wait">
      <div class="stage-kicker">{courseLabel(course)}</div>
      <h1 class="stage-award-title">{title}</h1>
      <p class="stage-lead">即將揭曉…</p>
    </main>
  );
}

function GodView({ scene }: { scene: Extract<AwardScene, { kind: 'stockgod' }> }) {
  const has = scene.winners.length > 0;
  const done = useCardDone(scene.course, 'stockgod', has);
  if (!done) return <EnvelopeView course={scene.course} award="stockgod" winners={scene.winners.map(godCard)} />;
  return (
    <main class="stage stage-god">
      {has && <Burst />}
      <div class="stage-kicker">{courseLabel(scene.course)}</div>
      <h1 class="stage-award-title">{AWARD_LABEL.stockgod}</h1>
      <div class="god-list">
        {!has && <p class="stage-lead">無人投資</p>}
        {scene.winners.slice(0, 6).map((w) => (
          <div class="god" key={w.name}>
            <span class="god-name">{w.name}</span>
            <span class="god-group">{splitGroupLabel(w.group).short}</span>
            <span class="god-payout">
              報酬 <Wan value={w.payout} ms={1800} from={0} /> 萬
            </span>
          </div>
        ))}
        {scene.winners.length > 6 && <p class="stage-lead">…等 {scene.winners.length} 人並列</p>}
      </div>
      <p class="stage-note">共 {scene.investors} 人投資 · 同分時，投得快的人得獎</p>
    </main>
  );
}

function PodiumView({ scene, pub }: { scene: Extract<AwardScene, { kind: 'podium' | 'rocket' }>; pub: PublicState }) {
  const isFirst = scene.kind === 'rocket';
  const done = useCardDone(scene.course, 'rocket', isFirst && scene.groups.length > 0);
  const idx = groupIndexMap(pub.courses[scene.course]);
  if (!done) return <EnvelopeView course={scene.course} award="rocket" winners={scene.groups.map(groupCard)} />;
  const many = scene.groups.length > 1;
  return (
    <main class={`stage stage-podium${isFirst ? ' stage-first' : ''}${many ? ' stage-many' : ''}`}>
      {isFirst && <Burst count={24} />}
      <div class="podium-head">
        <span class="podium-rank">No.{pad2(scene.rank)}</span>
        <span class="podium-title">
          <span class="podium-course">{courseLabel(scene.course)}</span>
          <h1 class="podium-award">{MULT_TEXT[scene.rank] ?? `第 ${scene.rank} 名`}</h1>
        </span>
        <span class="podium-mult">×{scene.groups[0]?.multiplier}</span>
      </div>
      <div class="podium-cards">
        {scene.groups.map((g) => (
          <GroupShowcaseCard key={g.group} course={scene.course} group={g.group} index={idx.get(g.group) ?? 0} info={g}>
            <div class="showcase-amount">
              最終金額 <Wan value={g.final} ms={1600} from={0} /> 萬
              {g.penalty > 0 && <small>（倒扣 {wan(g.penalty)} 萬）</small>}
            </div>
          </GroupShowcaseCard>
        ))}
      </div>
    </main>
  );
}

/** TNDA 天使投資獎：業師評分選出的組。還沒選得獎組別時顯示「業師評分中」 */
function AngelView({ scene, pub }: { scene: Extract<AwardScene, { kind: 'angel' }>; pub: PublicState }) {
  const has = scene.groups.length > 0;
  const done = useCardDone(scene.course, 'angel', has);
  const idx = groupIndexMap(pub.courses[scene.course]);
  if (!has) {
    return (
      <main class="stage stage-angel stage-angel-wait">
        <div class="stage-kicker">{courseLabel(scene.course)}</div>
        <h1 class="stage-award-title">TNDA 天使投資獎</h1>
        <p class="stage-lead">業師評分中…</p>
      </main>
    );
  }
  if (!done) return <EnvelopeView course={scene.course} award="angel" winners={scene.groups.map(groupCard)} />;
  const many = scene.groups.length > 1;
  return (
    <main class={`stage stage-podium stage-first stage-angel${many ? ' stage-many' : ''}`}>
      <Burst count={24} />
      <div class="podium-head">
        <span class="podium-rank">Angel</span>
        <span class="podium-title">
          <span class="podium-course">{courseLabel(scene.course)} · 業師評分</span>
          <h1 class="podium-award">TNDA 天使投資獎</h1>
        </span>
      </div>
      <div class="podium-cards">
        {scene.groups.map((g) => (
          <GroupShowcaseCard key={g.group} course={scene.course} group={g.group} index={idx.get(g.group) ?? 0} info={g} />
        ))}
      </div>
    </main>
  );
}

// ---------- 業師總結投影片 ----------

const slideImages = new Map<string, Promise<string | null>>();
function loadSlideImage(id: number, key: string): Promise<string | null> {
  let p = slideImages.get(key);
  if (!p) {
    p = rpc<{ image: string | null }>('lab_slide_image', { id })
      .then((r) => r.image)
      .catch((err) => {
        // 網路失敗不要永遠記住，之後重抓
        slideImages.delete(key);
        throw err;
      });
    slideImages.set(key, p);
  }
  return p;
}

function useSlideImage(id: number, ver: number | null): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    setSrc(null);
    if (ver === null) return;
    const key = `${id}|${ver}`;
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const attempt = () => {
      loadSlideImage(id, key).then(
        (s) => alive && setSrc(s),
        () => {
          if (alive) retry = setTimeout(attempt, 3000);
        },
      );
    };
    attempt();
    return () => {
      alive = false;
      if (retry) clearTimeout(retry);
    };
  }, [id, ver]);
  return src;
}

function Lines({ text }: { text: string }) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;
  return (
    <ul class="slide-lines">
      {lines.map((l, i) => (
        <li key={i} style={{ animationDelay: `${150 + i * 90}ms` }}>
          <span class="rule-num">{pad2(i + 1)}</span>
          {l.replace(/^[-•・*]\s*/, '')}
        </li>
      ))}
    </ul>
  );
}

export function SlideView({ scene, step, total }: { scene: SlideScene; step: number; total: number }) {
  const img = useSlideImage(scene.id, scene.imageVer);
  let body: ComponentChildren;
  if (scene.kind === 'title') {
    body = (
      <div class="slide-titlepage">
        <Sparkle class="stage-spark s1" size="6rem" color="#fff" />
        <Sparkle class="stage-spark s2" size="3rem" color="#000" />
        <ThemeTag size="lg" />
        <h1 class="slide-hero">{scene.title}</h1>
        {scene.subtitle && <p class="slide-sub">{scene.subtitle}</p>}
        {scene.body && <p class="slide-sub">{scene.body}</p>}
      </div>
    );
  } else if (scene.kind === 'recap') {
    body = (
      <div class="slide-recap">
        <h1 class="slide-title">{scene.title || '數字回顧'}</h1>
        {scene.subtitle && <p class="slide-sub">{scene.subtitle}</p>}
        <div class="recap-grid">
          {(scene.recap ?? []).map((c) => (
            <div class="recap-card" key={c.course}>
              <div class="recap-course">{courseLabel(c.course)}</div>
              <div class="recap-stats">
                <span>
                  <strong>
                    {c.joined}
                    <small> / {c.students}</small>
                  </strong>
                  <em>人參與</em>
                </span>
                <span>
                  <strong>
                    {wan(c.invested)}
                    <small> 萬</small>
                  </strong>
                  <em>總投資</em>
                </span>
              </div>
              {c.rocket && (
                <div class="recap-line">
                  <span class="finale-label">一飛沖天</span>
                  {fullNames(c.rocket)}
                </div>
              )}
              {c.stockGods && (
                <div class="recap-line">
                  <span class="finale-label">股神</span>
                  {c.stockGods.length ? c.stockGods.map((g) => g.name).join('、') : '從缺'}
                </div>
              )}
              {c.angel && c.angel.length > 0 && (
                <div class="recap-line">
                  <span class="finale-label">天使投資</span>
                  {fullNames(c.angel)}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  } else {
    body = (
      <div class={`slide-text${img ? ' with-image' : ''}`}>
        <div class="slide-text-main">
          <h1 class="slide-title">{scene.title}</h1>
          {scene.subtitle && <p class="slide-sub">{scene.subtitle}</p>}
          <Lines text={scene.body} />
        </div>
        {img && <img class="slide-image" src={img} alt="" />}
      </div>
    );
  }
  return (
    <main class={`stage stage-slide slide-${scene.kind}`}>
      {body}
      <footer class="slide-foot">
        <span>期末提報「{THEME}」 · 業師總結</span>
        <span class="slide-page">
          {pad2(step + 1)} / {pad2(total)}
        </span>
      </footer>
    </main>
  );
}
