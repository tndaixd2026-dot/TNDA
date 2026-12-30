// 這一組的資料：組員互評、作品簡報、過去作業、過去回饋。
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { PEER_ITEMS, type JudgeGroup, type Material, type MaterialKind } from '../../../shared/score.ts';
import type { CourseId } from '../../../shared/types.ts';
import { ApiError, rpc } from '../../api.ts';
import { Icon, type IconName } from './icons.tsx';

const REFRESH_MS = 30_000;
const RETRY_MS = 3000;

/** 抓這一組的資料：切換組時先顯示上次抓到的，背景每 30 秒更新 */
export function useJudgeGroup(token: string, course: CourseId | null, group: string | null, onSession: (message: string) => void) {
  const cache = useRef(new Map<string, JudgeGroup>());
  const [, bump] = useState(0);
  const [failed, setFailed] = useState(false);
  const session = useRef(onSession);
  session.current = onSession;
  useEffect(() => {
    if (!course || group === null) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setFailed(false);
    const load = async () => {
      let wait = REFRESH_MS;
      if (document.visibilityState !== 'hidden' || !cache.current.has(`${course}|${group}`)) {
        try {
          const d = await rpc<JudgeGroup | null>('lab_judge_group', { token, course, grp: group });
          if (!d?.members) throw new Error('empty');
          cache.current.set(`${course}|${group}`, d);
          if (alive) {
            setFailed(false);
            bump((n) => n + 1);
          }
        } catch (err) {
          if (err instanceof ApiError && err.code === 'bad_session') session.current(err.message);
          if (alive) setFailed(true);
          wait = RETRY_MS;
        }
      }
      if (alive) timer = setTimeout(load, wait);
    };
    void load();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [token, course, group]);
  return { data: cache.current.get(`${course}|${group}`) ?? null, failed };
}

type Tab = 'team' | 'work' | 'home' | 'feedback';
const TABS: readonly { key: Tab; label: string; icon: IconName }[] = [
  { key: 'team', label: '組員互評', icon: 'team' },
  { key: 'work', label: '作品簡報', icon: 'deck' },
  { key: 'home', label: '過去作業', icon: 'paper' },
  { key: 'feedback', label: '過去回饋', icon: 'talk' },
];

export function GroupInfo({ data, failed }: { data: JudgeGroup | null; failed: boolean }) {
  // 換組時留在同一個分頁，方便一組一組比
  const [tab, setTab] = useState<Tab>('team');
  const bar = useRef<HTMLDivElement>(null);
  function onKey(e: KeyboardEvent) {
    const i = TABS.findIndex((t) => t.key === tab);
    const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const next = (to + TABS.length) % TABS.length;
    setTab(TABS[next].key);
    bar.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  }
  return (
    <section class="mx-info" aria-label="這一組的資料">
      <div class="mx-tabs" role="tablist" aria-label="這一組的資料" ref={bar} onKeyDown={onKey}>
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`info-tab-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls="info-panel"
            tabIndex={tab === t.key ? 0 : -1}
            onClick={() => setTab(t.key)}
          >
            <Icon name={t.icon} />
            {t.label}
          </button>
        ))}
      </div>
      <div class="mx-panel" role="tabpanel" id="info-panel" tabIndex={0} aria-labelledby={`info-tab-${tab}`}>
        {!data ? (
          <p class="mx-empty" role="status">
            {failed ? '讀不到這組的資料，正在重試' : '讀取中…'}
          </p>
        ) : tab === 'team' ? (
          <Team data={data} />
        ) : tab === 'work' ? (
          <>
            <Materials title="簡報" icon="deck" items={ofKind(data, 'deck')} empty="還沒放簡報" />
            <Materials title="作品" icon="visual" items={ofKind(data, 'work')} empty="還沒放作品連結" />
          </>
        ) : tab === 'home' ? (
          <Materials icon="paper" items={ofKind(data, 'home')} empty="還沒有過去作業" />
        ) : (
          <Feedback items={ofKind(data, 'feedback')} />
        )}
      </div>
    </section>
  );
}

const ofKind = (d: JudgeGroup, kind: MaterialKind) => d.materials.filter((m) => m.kind === kind);

/** 只有 https:// 開頭的才做成連結 */
function Outside({ url, class: cls, children }: { url: string; class: string; children: ComponentChildren }) {
  if (!/^https:\/\//i.test(url)) return <div class={`${cls} is-plain`}>{children}</div>;
  return (
    <a class={cls} href={url} target="_blank" rel="noopener noreferrer">
      {children}
      <Icon name="out" size={20} class="mx-out" />
      <span class="mx-sr">（開新分頁）</span>
    </a>
  );
}

function Materials({ title, icon, items, empty }: { title?: string; icon: IconName; items: Material[]; empty: string }) {
  return (
    <div class="mx-mats">
      {title && <h2 class="mx-h">{title}</h2>}
      {items.length === 0 ? (
        <p class="mx-empty">{empty}</p>
      ) : (
        <ul>
          {items.map((m) => (
            <li key={m.id}>
              <Outside url={m.url} class="mx-mat">
                <Icon name={icon} />
                <span class="mx-mat-title">{m.title || title || '資料'}</span>
              </Outside>
              {m.body && <p class="mx-body">{m.body}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Feedback({ items }: { items: Material[] }) {
  if (items.length === 0) return <p class="mx-empty">還沒有過去回饋</p>;
  return (
    <ul class="mx-feedback">
      {items.map((m) => (
        <li key={m.id}>
          {m.title && <h2 class="mx-h">{m.title}</h2>}
          {m.body && <p class="mx-body">{m.body}</p>}
          {m.url && (
            <Outside url={m.url} class="mx-mat">
              <Icon name="paper" />
              <span class="mx-mat-title">看原文</span>
            </Outside>
          )}
        </li>
      ))}
    </ul>
  );
}

function Team({ data }: { data: JudgeGroup }) {
  if (data.members.length === 0) return <p class="mx-empty">名單上還沒有這組的組員</p>;
  if (data.members.every((m) => !m.submitted && m.raters === 0)) return <p class="mx-empty">這組還沒有人填互評</p>;
  return (
    <>
      <div class="mx-legend">
        <span>
          <i class="mx-key is-peer" aria-hidden="true" />
          組員給的平均
        </span>
        <span>
          <i class="mx-key is-self" aria-hidden="true" />
          自評
        </span>
        <span>滿分 5</span>
      </div>
      <ul class="mx-team">
        {data.members.map((m) => (
          <li key={m.name} class="mx-member">
            <div class="mx-member-nums">
              <h2>
                <Icon name="person" size={22} />
                {m.name}
              </h2>
              <p class="mx-role">{m.submitted ? `負責 ${m.role || '（沒寫）'}` : '本人還沒填互評'}</p>
              {(m.peer || m.self) && PEER_ITEMS.map((it, i) => (
                <Bar key={it.label} label={it.label} peer={m.peer ? m.peer[i] : null} self={m.self ? m.self[i] : null} />
              ))}
            </div>
            <div class="mx-member-notes">
              <p class="mx-raters">{m.mates === 0 ? '這組只有一個人' : m.raters === 0 ? '組員還沒填' : `${m.mates} 位組員，${m.raters} 位填了`}</p>
              {m.notes.length > 0 && (
                <ul>
                  {m.notes.map((n, i) => (
                    <li key={i}>「{n}」</li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ul>
      <div class="mx-thanks">
        <h2 class="mx-h">最想感謝或最想改善的一件事</h2>
        {data.thanks.length === 0 ? (
          <p class="mx-empty">還沒有人填</p>
        ) : (
          <ul>
            {data.thanks.map((t, i) => (
              <li key={i}>「{t}」</li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function Bar({ label, peer, self }: { label: string; peer: number | null; self: number | null }) {
  return (
    <div class="mx-bar">
      <span class="mx-bar-label">{label}</span>
      <span class="mx-bar-track" aria-hidden="true">
        {peer !== null && <span class="is-peer" style={{ width: `${(peer / 5) * 100}%` }} />}
        {self !== null && <span class="is-self" style={{ width: `${(self / 5) * 100}%` }} />}
      </span>
      <strong>{peer === null ? '–' : peer.toFixed(1)}</strong>
      <span class="mx-bar-self">自評 {self ?? '–'}</span>
    </div>
  );
}
