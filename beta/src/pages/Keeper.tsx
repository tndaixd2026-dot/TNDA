// 負責放得獎卡片的助理：投資旁邊多一頁「得獎信封」。封盤後看得到每個信封要放誰，放好一個按一個；其他後台資料都看不到。
// 誰負責是助教在後台「名牌帳號」選的。
import { useEffect, useRef, useState } from 'preact/hooks';
import { COURSE_IDS, courseLabel, envelopeState, type AwardId, type CourseId, type Envelope, type KeeperView } from '../../shared/types.ts';
import { ApiError, rpc } from '../api.ts';
import { useToast } from '../ui/common.tsx';
import { EnvelopeList, envelopesDone, neededEnvelopes, type Pack } from '../ui/EnvelopeList.tsx';
import { AppHeader, TabButton, type PageProps } from './Home.tsx';
import { Market } from './Student.tsx';

export function StaffPages(props: PageProps) {
  const { token, live, now, onLogout } = props;
  const [view, setView] = useState<KeeperView | null>(null);
  const [tab, setTab] = useState<'invest' | 'envelope'>('invest');
  const [saving, setSaving] = useState<string[]>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const toast = useToast();
  const seq = useRef(0);
  const version = live.pub!.version;
  const [retry, setRetry] = useState(0);

  // 公開狀態一變（封盤、確認得獎組、別人放好了、後台改了負責的人）就重新問一次
  useEffect(() => {
    const id = ++seq.current;
    let timer: ReturnType<typeof setTimeout> | null = null;
    rpc<KeeperView>('lab_keeper', { token }).then(
      (v) => id === seq.current && setView(v),
      (err: unknown) => {
        if (id !== seq.current) return;
        if (err instanceof ApiError && err.code === 'bad_session') onLogout(err.message);
        else timer = setTimeout(() => setRetry((n) => n + 1), 3000);
      },
    );
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [token, version, retry]);

  // 網路慢的時候可以一個接一個按：排隊，一個存好再存下一個
  const pack: Pack = (course, award, winners, done) => {
    const key = `${course}:${award}`;
    setSaving((l) => [...l, key]);
    queue.current = queue.current.then(async () => {
      const id = ++seq.current;
      try {
        const v = await rpc<KeeperView>('lab_keeper_envelope', { token, course, award, winners });
        if (id === seq.current) setView(v);
        toast.show(done);
      } catch (err) {
        if (err instanceof ApiError && err.code === 'bad_session') return onLogout(err.message);
        toast.show((err as Error).message, 'error');
        // 得獎組剛剛換了、已經不是負責的人：馬上看最新的
        if (err instanceof ApiError) setRetry((n) => n + 1);
      }
      setSaving((l) => l.filter((k) => k !== key));
    });
  };

  function go(t: typeof tab) {
    if (t === tab) return;
    setTab(t);
    window.scrollTo(0, 0);
  }

  const keeper = view?.keeper ? view : null;
  const on = keeper && tab === 'envelope';
  const lists = keeper?.envelopes ? COURSE_IDS.map((c) => neededEnvelopes(keeper.envelopes![c])) : [];
  const left = lists.reduce((n, l) => n + l.filter((e) => e.winners.length > 0 || e.packed).length - envelopesDone(l), 0);
  const changed = lists.some((l) => l.some((e) => envelopeState(e) === 'changed'));
  return (
    <>
      <AppHeader live={live} now={now} face={props.face} onLogout={onLogout} quiet={!!on}>
        {keeper && (
          <>
            <TabButton on={!on} onClick={() => go('invest')} label="投資" />
            <TabButton on={!!on} onClick={() => go('envelope')} label="得獎信封" hot={!on && left > 0} hint={changed ? '要重放' : left > 0 ? `${left} 個沒放` : undefined} />
          </>
        )}
      </AppHeader>
      {on ? <Envelopes envelopes={keeper.envelopes} saving={saving} onPack={pack} /> : <Market {...props} />}
      {toast.node}
    </>
  );
}

function Envelopes({ envelopes, saving, onPack }: { envelopes: Record<CourseId, Envelope[]> | null; saving: string[]; onPack: Pack }) {
  // 名牌背面印著密碼，別人也登得進來：只有第一支打開的手機看得到
  if (!envelopes)
    return (
      <main class="kpr">
        <h1>得獎信封</h1>
        <p>這個帳號的得獎信封已經在另一支手機打開了，這裡看不到得獎組</p>
        <p class="kpr-wait">要換成這支手機：把那一支登出，或請後台在「名牌帳號」按「不負責信封」，再按一次「負責信封」</p>
        <p class="kpr-wait">不是你自己打開的，馬上跟後台說</p>
      </main>
    );
  const busy = (c: CourseId) => (award: AwardId) => saving.includes(`${c}:${award}`);
  return (
    <main class="kpr">
      <h1>得獎信封</h1>
      <p>把卡片放進信封，放好一個按一個。頒獎前不要讓別人看到這一頁</p>
      {COURSE_IDS.map((c) => {
        const list = neededEnvelopes(envelopes[c]);
        return list.length > 0 ? (
          <EnvelopeList key={c} c={c} list={list} busy={busy(c)} onPack={onPack} />
        ) : (
          <section key={c} class="envp-course" aria-label={`${courseLabel(c)}的信封`}>
            <h3>{courseLabel(c)}</h3>
            <p class="kpr-wait">還沒封盤，封盤後這裡會出現得獎組</p>
          </section>
        );
      })}
    </main>
  );
}
