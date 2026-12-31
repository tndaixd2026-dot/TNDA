// 當天現場的「背景音樂」：開場前、中場休息、散場放 Spotify 播放清單。哪一台電腦都能按，聲音從負責播放的那台出來。
import { useEffect, useRef, useState } from 'preact/hooks';
import { clockTime } from '../../shared/format.ts';
import { isMusicTime, momentLabel, quietAt, type MusicState } from '../../shared/music.ts';
import { Cover, SpotifyMark } from '../ui/NowPlaying.tsx';
import { canAuthorize, redirectUri } from '../ui/spotify.ts';
import { canPlayMusic } from '../ui/use-music.ts';
import type { AdminCtx } from './AdminLive.tsx';

export function MusicCard({ ctx }: { ctx: AdminCtx }) {
  const m = ctx.music.state;
  const ready = m !== null && m.clientId !== null && m.playlist !== null;
  return (
    <section class="mus" aria-labelledby="mus-title">
      <div class="mus-head">
        <h2 id="mus-title" class="live-h">
          背景音樂
        </h2>
        <span class="mus-note">{ready || !canPlayMusic ? stopNote(ctx) : ''}</span>
      </div>
      {!canPlayMusic ? (
        <p class="mus-text">預覽版連不到 Spotify，請到測試版網址用</p>
      ) : m === null ? (
        <p class="mus-text">讀取中…</p>
      ) : (
        <>
          {ready && <Deck ctx={ctx} m={m} />}
          <Setup ctx={ctx} m={m} ready={ready} />
        </>
      )}
    </section>
  );
}

/** 什麼時候會自己停 */
function stopNote({ music, pub }: AdminCtx): string {
  const at = quietAt(pub);
  if (music.moment !== 'end' && isMusicTime(music.moment) && at < Infinity) return `${clockTime(at)} ${music.moment === 'before' ? '開場' : '中場結束'}時自己停`;
  if (music.moment === 'end') return '散場時放，放完按暫停';
  return '開場前、中場休息、散場用，其他時間不會自己播';
}

function Deck({ ctx, m }: { ctx: AdminCtx; m: MusicState }) {
  const { music, ask } = ctx;
  const s = m.status;
  const usable = m.online && s !== null && s.state !== 'connecting' && s.state !== 'login' && (s.state !== 'click' || music.mine);
  const track = m.online && s?.title && (s.state === 'playing' || s.state === 'paused') ? s : null;

  async function toggle() {
    if (m.playing) return void music.send({ pause: true });
    if (
      !isMusicTime(music.moment) &&
      !(await ask({ title: `現在是${momentLabel(music.moment)}，要放音樂嗎？`, body: '平常只在開場前、中場休息和散場放', ok: '放音樂' }))
    )
      return;
    await music.send({ play: music.moment });
  }

  const starting = m.playing && m.online && s?.state !== 'playing';
  return (
    <>
      <div class="mus-deck">
        <Cover song={track} link={track?.link} />
        <div class="mus-now" aria-live="polite">
          <span class={`mus-state${s?.state === 'playing' && m.online ? ' on' : ''}`}>{track ? (starting ? '正在接上聲音' : s?.state === 'playing' ? '現在播放' : '暫停中') : '背景音樂'}</span>
          <strong class="mus-title">
            {track?.link ? (
              <a href={track.link} target="_blank" rel="noreferrer">
                {track.title}
              </a>
            ) : track ? (
              track.title
            ) : (
              headline(m, music.mine)
            )}
          </strong>
          <span class="mus-sub">{track ? track.artist : detail(m, music.mine)}</span>
          {track && (
            <span class="mus-from">
              <SpotifyMark class="mus-mark" />
              {track.album}
            </span>
          )}
        </div>
        <div class="mus-bar">
          <button type="button" class="btn mus-btn" aria-label="上一首" disabled={!usable || !m.playing} onClick={() => void music.send({ skip: -1 })}>
            <Icon d="M6 5h2.5v14H6zM20 5v14L9.5 12z" />
          </button>
          <button type="button" class="btn mus-btn mus-play" disabled={!usable && !m.playing} onClick={() => void toggle()}>
            <Icon d={m.playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M7 4.5v15L20 12z'} />
            {m.playing ? '暫停' : '播放'}
          </button>
          <button type="button" class="btn mus-btn" aria-label="下一首" disabled={!usable || !m.playing} onClick={() => void music.send({ skip: 1 })}>
            <Icon d="M4 5v14l10.5-7zM15.5 5H18v14h-2.5z" />
          </button>
          <Volume ctx={ctx} m={m} />
        </div>
      </div>
      <div class="mus-foot">
        <span>{!m.online ? '現在沒有電腦在播' : `${music.mine ? '聲音從這台電腦出來，後台分頁不要關' : '聲音從另一台電腦出來'}${isMusicTime(music.moment) ? '。LED 牆和電視會放封面和歌名' : ''}`}</span>
        {music.mine && (s?.state === 'login' || s?.state === 'account') ? (
          <button type="button" class="btn ads-btn ads-ink" disabled={music.busy} onClick={() => void music.claim(true)}>
            重新連接 Spotify
          </button>
        ) : (
          !music.mine && (
            <button
              type="button"
              class={`btn ads-btn${m.online ? '' : ' ads-ink'}`}
              disabled={music.busy}
              onClick={async () => {
                if (m.playing && m.online && !(await ask({ title: '改由這台電腦播放？', body: '另一台會馬上停下來，這台要再按一次播放', ok: '改用這台' }))) return;
                await music.claim();
              }}
            >
              用這台電腦播
            </button>
          )
        )}
      </div>
    </>
  );
}

function headline(m: MusicState, mine: boolean): string {
  if (!m.online) return m.playing ? '播放的電腦斷線了' : '先選一台電腦來播';
  switch (m.status?.state) {
    case 'login':
      return '要重新連接 Spotify';
    case 'click':
      return mine ? '再按一次播放' : '到播放的那台電腦點一下後台畫面';
    case 'account':
      return '這個 Spotify 帳號不能用';
    case 'error':
      return '播不出來';
    case 'ready':
    case 'playing':
    case 'paused':
      return m.playing ? '正在接上聲音…' : '準備好了';
    default:
      return '正在連 Spotify…';
  }
}
function detail(m: MusicState, mine: boolean): string {
  if (!m.online && m.playing) return '它 30 秒內沒連上就會自己停';
  if (!m.online) return '在接喇叭的電腦打開這個後台，按「用這台電腦播」';
  switch (m.status?.state) {
    case 'login':
      return mine ? '按下面的「重新連接 Spotify」' : '到播放的那台電腦按「重新連接 Spotify」';
    case 'click':
      return '瀏覽器要有人點過才會出聲';
    case 'account':
    case 'error':
      return m.status.message ?? '再按一次播放';
    case 'connecting':
      return m.status.message ?? '';
    default:
      return m.playing ? '' : '按播放就會放設定好的播放清單';
  }
}

/** 拖的時候先在畫面上動，停一下才送出去 */
function Volume({ ctx, m }: { ctx: AdminCtx; m: MusicState }) {
  const [local, setLocal] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const send = useRef(ctx.music.send);
  send.current = ctx.music.send;
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const value = local ?? m.volume;
  return (
    // 不用 label 包起來：按到旁邊的字也會把焦點放到滑桿，頒獎時簡報筆的 → 就變成調音量
    <div class="mus-vol">
      <span id="mus-vol-label">音量</span>
      <input
        aria-labelledby="mus-vol-label"
        type="range"
        min={0}
        max={100}
        step={5}
        value={value}
        // 放開後也不留焦點；用 Tab 選到的還是可以用方向鍵調
        onPointerUp={(e) => (e.currentTarget as HTMLInputElement).blur()}
        onInput={(e) => {
          const v = Number((e.target as HTMLInputElement).value);
          setLocal(v);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            timer.current = null;
            void send.current({ volume: v }).then(() => {
              if (!timer.current) setLocal(null);
            });
          }, 200);
        }}
      />
      <output>{value}</output>
    </div>
  );
}

/** 第一次用：填 Spotify 應用程式的 Client ID 和播放清單。設好之後收起來 */
function Setup({ ctx, m, ready }: { ctx: AdminCtx; m: MusicState; ready: boolean }) {
  const { music, notify } = ctx;
  // null＝沒有改過：跟著別台存的走，儲存時也不送出去
  const [client, setClient] = useState<string | null>(null);
  const [list, setList] = useState<string | null>(null);
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? !ready;
  const clientText = client ?? m.clientId ?? '';
  const listText = list ?? (m.playlist ? `https://open.spotify.com/playlist/${m.playlist}` : '');
  async function save(e: Event) {
    e.preventDefault();
    if (!(await music.send({ ...(client === null ? {} : { clientId: client }), ...(list === null ? {} : { playlist: list }) }))) return;
    notify('背景音樂設定好了');
    setClient(null);
    setList(null);
    setOpen(false);
  }
  return (
    <details
      class="backup mus-setup"
      open={shown}
      onToggle={(e) => {
        const now = (e.target as HTMLDetailsElement).open;
        if (now !== shown) setOpen(now);
      }}
    >
      <summary>Spotify 設定</summary>
      <ol class="mus-steps">
        <li>
          用有 Premium 的帳號打開{' '}
          <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer">
            Spotify 開發者網站
          </a>
          ，按 Create app
        </li>
        <li>
          Redirect URI 貼上 <code>{redirectUri()}</code>，API 勾 Web API 和 Web Playback SDK
        </li>
        {!canAuthorize() && <li>Spotify 只接受 https 或 127.0.0.1 開頭的網址，請先換網址打開這個後台</li>}
        <li>存好後把 Client ID 貼到下面，Client secret 不用</li>
      </ol>
      <form class="mus-form" onSubmit={save}>
        <label class="field-label" for="mus-client">
          Client ID
        </label>
        <input id="mus-client" class="text-input" value={clientText} autocomplete="off" spellcheck={false} onInput={(e) => setClient((e.target as HTMLInputElement).value)} />
        <label class="field-label" for="mus-list">
          播放清單連結
        </label>
        <input id="mus-list" class="text-input" value={listText} autocomplete="off" spellcheck={false} onInput={(e) => setList((e.target as HTMLInputElement).value)} />
        <div class="mus-form-row">
          <button type="submit" class="btn ads-btn ads-ink" disabled={music.busy || !clientText.trim() || !listText.trim() || (client === null && list === null)}>
            儲存
          </button>
          {ready && (
            <button type="button" class="btn ads-btn" disabled={music.busy} onClick={() => void music.forget().then(() => notify('這台電腦已經登出 Spotify'))}>
              這台電腦登出 Spotify
            </button>
          )}
        </div>
      </form>
    </details>
  );
}

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="currentColor">
    <path d={d} />
  </svg>
);
