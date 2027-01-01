// 背景音樂：後台指令（真正的 SQL）、流程在哪一段、播放的分頁什麼時候一定要停。Spotify 用假的播放器代替。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isMusicTime, musicMoment, quietAt, type MusicState, type MusicStatus } from '../shared/music.ts';
import type { PublicState } from '../shared/types.ts';
import { LOST_MS, MusicPlayer } from '../src/ui/music-player.ts';
import { SpotifyError, type SdkPlayer, type SdkState } from '../src/ui/spotify.ts';
import { PW, call, db, reset, state, useInvestServer, type Err } from './kit.ts';

const LIST = 'A1b2C3d4E5f6G7h8I9j0Kl';
const CLIENT = '0123456789abcdef0123456789abcdef';

describe('後台指令', () => {
  useInvestServer();
  const music = (patch?: Record<string, unknown>) => call<MusicState & Err>('lab_admin_music', { pw: PW, patch: patch ?? null });
  const report = (who: string, status: Record<string, unknown>) => call<MusicState & Err>('lab_admin_music_report', { pw: PW, who, status });
  beforeEach(async () => {
    await db.pg.exec(`delete from lab.music where id = 1; insert into lab.music (id) values (1);`);
  });

  it('設定：Client ID 和播放清單要對，貼整串分享連結也可以', async () => {
    expect((await music({ clientId: 'abc' })).error).toBe('bad_client');
    expect((await music({ playlist: 'https://open.spotify.com/album/' + LIST })).error).toBe('bad_playlist');
    for (const link of [`https://open.spotify.com/playlist/${LIST}?si=abc123`, `https://open.spotify.com/intl-tw/playlist/${LIST}`, `spotify:playlist:${LIST}`, LIST]) {
      await music({ playlist: '' });
      expect((await music({ clientId: ` ${CLIENT.toUpperCase()} `, playlist: link })).playlist).toBe(LIST);
    }
    expect((await music()).clientId).toBe(CLIENT);
    expect((await music({ clientId: '' })).clientId).toBeNull();
  });

  it('播放、暫停、換歌、音量；只有負責播放的分頁能回報', async () => {
    expect(await music({ device: 'tab-a' })).toMatchObject({ device: 'tab-a', online: true, playing: false, cmd: 1 });
    expect(await music({ play: 'before' })).toMatchObject({ playing: true, moment: 'before', cmd: 2 });
    expect(await music({ skip: 1 })).toMatchObject({ next: 1, prev: 0, cmd: 2, playing: true });
    expect(await music({ skip: -1 })).toMatchObject({ next: 1, prev: 1 });
    expect(await music({ volume: 300 })).toMatchObject({ volume: 100 });
    expect((await music({ volume: 'x' })).error).toBe('bad_volume');
    expect((await report('tab-b', { state: 'playing', title: '別台' })).status).toBeNull();
    expect((await report('tab-a', { state: 'playing', title: '歌', artist: null, token: '不該存' })).status).toEqual({ state: 'playing', title: '歌' });
    // 換一台播：先停下來，舊的狀態不留
    expect(await music({ device: 'tab-b' })).toMatchObject({ device: 'tab-b', playing: false, status: null, cmd: 3 });
  });

  it('歌名、歌手、專輯和封面：封面只收 Spotify 的網址；大螢幕只在真的播放時拿得到', async () => {
    const now = async () => (await call<{ song: Record<string, string> | null }>('lab_now_playing')).song;
    const song = { title: '歌', artist: '歌手', album: '專輯', cover: 'https://i.scdn.co/image/ab67616d0000b273', link: `https://open.spotify.com/track/${LIST}` };
    await music({ device: 'tab-a' });
    await music({ play: 'before' });
    expect(await now()).toBeNull();
    expect((await report('tab-a', { state: 'playing', ...song, trace: 'x'.repeat(900) })).status).toEqual({ state: 'playing', ...song, trace: 'x'.repeat(600) });
    expect(await now()).toEqual(song);
    // 暫停、播放的電腦不見了、已經按了暫停：都不顯示
    await report('tab-a', { state: 'paused', ...song });
    expect(await now()).toBeNull();
    await report('tab-a', { state: 'playing', ...song });
    await db.pg.exec(`update lab.music set seen_at = now() - interval '11 seconds' where id = 1`);
    expect(await now()).toBeNull();
    await report('tab-a', { state: 'playing', ...song });
    expect(await now()).toEqual(song);
    await music({ pause: true });
    expect(await now()).toBeNull();
    for (const cover of ['http://i.scdn.co/image/a', 'https://example.com/a', 'https://i.scdn.co.example.com/a', 'https://i.scdn.co/a?x=1', 'javascript:alert(1)'])
      expect((await report('tab-a', { state: 'playing', title: '歌', cover, link: cover })).status).toEqual({ state: 'playing', title: '歌' });
    expect((await report('tab-a', { state: 'playing', cover: 'https://image-cdn-ak.spotifycdn.com/image/ab67' })).status?.cover).toBeTruthy();
  });

  it('自己停下來的分頁不會蓋掉後來按的播放', async () => {
    await music({ device: 'tab-a' });
    await music({ play: 'before' });
    await music({ play: 'break' });
    expect(await music({ pause: true, cmd: 2 })).toMatchObject({ playing: true, moment: 'break', cmd: 3 });
    expect(await music({ pause: true, cmd: 3 })).toMatchObject({ playing: false, cmd: 4 });
  });

  it('播放的分頁不見了，十秒後就不算連線', async () => {
    await music({ device: 'tab-a' });
    await db.pg.exec(`update lab.music set seen_at = now() - interval '11 seconds' where id = 1`);
    expect((await music()).online).toBe(false);
    expect((await report('tab-a', { state: 'ready' })).online).toBe(true);
    // 播到一半不見：一分鐘後就不算在播，隔天打開不會還寫著播放中
    await music({ play: 'before' });
    await db.pg.exec(`update lab.music set seen_at = now() - interval '25 seconds' where id = 1`);
    expect(await report('tab-a', { state: 'playing' })).toMatchObject({ online: true, playing: true });
    await db.pg.exec(`update lab.music set seen_at = now() - interval '31 seconds' where id = 1`);
    expect(await music()).toMatchObject({ online: false, playing: false });
    // 又連上了：那次播放已經不算數，不會突然響
    expect(await report('tab-a', { state: 'paused' })).toMatchObject({ online: true, playing: false });
  });

  it('流程在哪一段', async () => {
    await reset();
    const at = (o: Record<string, unknown>) => {
      const s = structuredClone(base) as PublicState;
      Object.assign(s.stage, o.stage);
      Object.assign(s.courses.wed, o.wed);
      Object.assign(s.courses.thu, o.thu);
      return s;
    };
    const base = await state();
    const wed = base.event.startAt.wed!;
    const thu = base.event.startAt.thu!;
    const MIN = 60_000;
    expect(musicMoment(base, wed - 6 * MIN)).toBe('before');
    expect(quietAt(base)).toBe(wed - 5 * MIN);
    // 主持人 5 分鐘前開場，還沒按開盤也要停
    expect(musicMoment(base, wed - 5 * MIN)).toBe('opening');
    // 開始投資說明也要停
    expect(musicMoment(at({ stage: { mode: 'guide' } }), wed - 8 * MIN)).toBe('guide');
    expect(musicMoment(at({ wed: { phase: 'open' } }), wed)).toBe('wed:open');
    expect(musicMoment(at({ wed: { phase: 'dark' } }), wed)).toBe('wed:dark');
    const half = at({ wed: { phase: 'closed' } });
    expect(musicMoment(half, thu - 1)).toBe('break');
    expect(musicMoment(half, thu)).toBe('break-over');
    expect(quietAt(half)).toBe(thu);
    // 只有週四的名單：週三不算
    const only = at({ wed: { students: 0 } });
    expect([musicMoment(only, wed), quietAt(only)]).toEqual(['before', thu - 5 * MIN]);
    expect(musicMoment(at({ wed: { phase: 'closed' }, thu: { phase: 'open' } }), thu)).toBe('thu:open');
    const end = { wed: { phase: 'closed' }, thu: { phase: 'closed' } };
    expect(musicMoment(at(end), thu)).toBe('closed');
    expect(musicMoment(at({ ...end, stage: { mode: 'awards' } }), thu)).toBe('awards');
    expect(musicMoment(at({ stage: { mode: 'summary' } }), wed - 60 * MIN)).toBe('summary');
    expect(musicMoment(at({ ...end, stage: { mode: 'end' } }), thu)).toBe('end');
    // 本來就會放音樂的只有開場前、中場、散場
    expect(['before', 'opening', 'wed:open', 'wed:dark', 'break', 'break-over', 'thu:open', 'closed', 'awards', 'summary', 'end'].filter(isMusicTime)).toEqual(['before', 'break', 'end']);
  });
});

/** 假的 Spotify：照官方播放器的事件和回傳 */
const TRACK = (n: number) => ({
  id: `id${n}`,
  name: `歌${n}`,
  artists: [{ name: '甲' }, { name: '乙' }],
  album: {
    name: '專輯',
    images: [
      { url: 'https://i.scdn.co/image/small', width: 64, height: 64 },
      { url: 'https://i.scdn.co/image/large', width: 640, height: 640 },
    ],
  },
});
const SONG1 = { title: '歌1', artist: '甲、乙', album: '專輯', cover: 'https://i.scdn.co/image/large', link: 'https://open.spotify.com/track/id1' };
/** false＝連得上，但一直等不到 ready */
let connectOk = true;
class FakeSdk implements SdkPlayer {
  playing = false;
  uri: string | null = null;
  track = 0;
  volume = 1;
  gone = false;
  /** 暫停沒有反應（測最後一招：直接斷開） */
  stuck = false;
  /** 指令都不回來 */
  hang = false;
  /** 暫停、播放說好了以後，過多久才真的變（真的 Spotify 會慢一點） */
  lag = 0;
  /** 接著播沒有反應 */
  deaf = false;
  /** 暫停後就問不到狀態 */
  amnesia = false;
  born = Date.now();
  private on = new Map<string, (x: never) => void>();
  addListener(e: string, cb: (x: never) => void) {
    this.on.set(e, cb);
  }
  emit(e: string, x?: unknown) {
    this.on.get(e)?.(x as never);
  }
  state(): SdkState | null {
    return this.uri === null ? null : { paused: !this.playing, context: { uri: this.uri }, track_window: { current_track: TRACK(this.track) } };
  }
  later(playing: boolean) {
    if (this.lag > 0) setTimeout(() => !this.gone && this.set(playing), this.lag);
    else this.set(playing);
  }
  set(playing: boolean) {
    this.playing = playing;
    this.emit('player_state_changed', this.state());
  }
  async connect() {
    if (connectOk) this.emit('ready', { device_id: 'dev1' });
    return true;
  }
  disconnect() {
    this.gone = true;
    this.playing = false;
  }
  async pause() {
    if (!this.stuck) this.later(false);
  }
  async resume() {
    if (!this.deaf && this.uri) this.later(true);
  }
  async nextTrack() {
    if (this.hang) return new Promise<void>(() => undefined);
    this.track++;
    this.set(true);
  }
  async previousTrack() {
    this.track--;
    this.set(true);
  }
  async setVolume(v: number) {
    this.volume = v;
  }
  async getCurrentState() {
    return this.amnesia && !this.playing ? null : this.state();
  }
}

describe('負責播放的分頁', () => {
  let m: MusicState;
  let moment: string;
  let online: boolean;
  let connected: boolean;
  let sdks: FakeSdk[];
  let apiError: SpotifyError | null;
  let api: string[];
  let taken: number;
  let sdkError: SpotifyError | null;
  /** 每個新的播放器連上之後，過多久 Spotify 的伺服器才認得 */
  let register: number;
  let p: MusicPlayer;
  let timer: ReturnType<typeof setInterval>;
  const sdk = () => sdks[sdks.length - 1];
  const loud = () => sdks.some((s) => s.playing && s.volume > 0);

  function patch(x: Record<string, unknown>): MusicState {
    if ('cmd' in x && x.cmd !== m.cmd) return { ...m };
    if ('pause' in x) m = { ...m, playing: false, cmd: m.cmd + 1 };
    if ('play' in x) m = { ...m, playing: true, moment: x.play as string, cmd: m.cmd + 1 };
    if ('volume' in x) m = { ...m, volume: x.volume as number };
    if (x.skip === 1) m = { ...m, next: m.next + 1 };
    if (x.skip === -1) m = { ...m, prev: m.prev + 1 };
    return { ...m };
  }
  const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  function open() {
    p = new MusicPlayer({
      who: 'me',
      report: async (status: MusicStatus) => {
        if (!online) throw new Error('斷線');
        if (m.device === 'me') m = { ...m, status, online: true };
        return { ...m };
      },
      patch: async (x) => {
        if (!online) throw new Error('斷線');
        return patch(x);
      },
      moment: () => moment,
      connected: () => connected,
      poke: () => undefined,
      createSdk: async () => {
        if (sdkError) throw sdkError;
        sdks.push(new FakeSdk());
        return sdk();
      },
      token: async () => 'token',
      api: async (method, path, body) => {
        api.push(`${method} ${path.split('?')[0]}`);
        if (!path.startsWith('/me/player/play')) return;
        if (apiError) throw apiError;
        if (Date.now() - sdk().born < register) throw new SpotifyError('device', '找不到', '404 Device not found');
        sdk().uri = (body as { context_uri: string }).context_uri;
        sdk().track = 1;
        sdk().set(true);
      },
      onTaken: () => taken++,
    });
    void p.start();
    clearInterval(timer);
    timer = setInterval(() => void p.tick(), 1000);
  }
  beforeEach(async () => {
    vi.useFakeTimers();
    m = { clientId: CLIENT, playlist: LIST, playing: false, moment: null, cmd: 5, volume: 60, next: 3, prev: 1, device: 'me', online: true, status: null };
    [moment, online, connected, sdks, apiError, api, taken] = ['break', true, true, [], null, [], 0];
    sdkError = null;
    register = 0;
    connectOk = true;
    open();
    await go(1500);
  });
  afterEach(() => {
    clearInterval(timer);
    p.stop();
    vi.useRealTimers();
  });

  it('播放、換歌、音量、暫停、接著播', async () => {
    expect(p.status.state).toBe('ready');
    expect(loud()).toBe(false);
    patch({ play: 'break' });
    await go(1000);
    expect(loud()).toBe(true);
    expect(sdk().volume).toBe(0.6);
    expect(sdk().uri).toBe(`spotify:playlist:${LIST}`);
    expect(p.status).toEqual({ state: 'playing', ...SONG1 });
    patch({ skip: 1 });
    patch({ skip: 1 });
    patch({ volume: 20 });
    await go(1000);
    expect([sdk().track, sdk().volume]).toEqual([3, 0.2]);
    patch({ skip: -1 });
    await go(1000);
    expect(sdk().track).toBe(2);
    patch({ pause: true });
    await go(4000);
    expect(loud()).toBe(false);
    expect(p.status.state).toBe('paused');
    // 同一張清單接著播，不從第一首開始
    patch({ play: 'break' });
    await go(1000);
    expect([loud(), sdk().track, sdk().volume]).toEqual([true, 2, 0.2]);
    expect(api.filter((x) => x === 'PUT /me/player/play')).toHaveLength(1);
  });

  it.each(['break-over', 'thu:open', 'awards', 'summary'])('流程走到 %s：三秒內沒有聲音，後台也變成暫停，而且不會自己再響', async (next) => {
    patch({ play: 'break' });
    await go(2000);
    expect(loud()).toBe(true);
    moment = next;
    await go(3000);
    expect(loud()).toBe(false);
    await go(2000);
    expect(m.playing).toBe(false);
    // 又回到中場（例如取消封盤）也要有人按
    moment = 'break';
    await go(60_000);
    expect(loud()).toBe(false);
  });

  it('網路斷了：流程照時間走到下一段還是會停；一直連不上也會停，恢復後不會自己播', async () => {
    patch({ play: 'break' });
    await go(2000);
    online = false;
    moment = 'break-over';
    await go(3000);
    expect(loud()).toBe(false);
    online = true;
    await go(2000);
    expect(m.playing).toBe(false);

    moment = 'break';
    patch({ play: 'break' });
    await go(2000);
    expect(loud()).toBe(true);
    // 短暫斷線照樣播
    online = false;
    await go(LOST_MS - 5000);
    expect(loud()).toBe(true);
    await go(10_000);
    expect(loud()).toBe(false);
    online = true;
    await go(20_000);
    expect([loud(), m.playing]).toEqual([false, false]);
  });

  it('公開狀態查不到時不知道流程走到哪，也會停', async () => {
    patch({ play: 'break' });
    await go(2000);
    connected = false;
    await go(LOST_MS + 5000);
    expect(loud()).toBe(false);
  });

  it('按播放時流程已經往下走了：不播', async () => {
    moment = 'awards';
    patch({ play: 'break' });
    await go(5000);
    expect([loud(), m.playing]).toEqual([false, false]);
    expect(api).toEqual([]);
    // 確認過要在頒獎時放，就可以放
    patch({ play: 'awards' });
    await go(1000);
    expect(loud()).toBe(true);
  });

  it('有人從 Spotify app 按播放：馬上停；按暫停：後台跟著變', async () => {
    patch({ play: 'break' });
    await go(1000);
    patch({ pause: true });
    await go(4000);
    sdk().volume = 1;
    sdk().set(true);
    await go(4000);
    expect(sdk().playing).toBe(false);
    patch({ play: 'break' });
    await go(1000);
    sdk().set(false);
    await go(12_000);
    expect(m.playing).toBe(false);
  });

  it('暫停沒反應：直接斷開，再重新連線等人按', async () => {
    patch({ play: 'break' });
    await go(1000);
    sdk().stuck = true;
    moment = 'awards';
    await go(6000);
    expect(sdks[0].gone).toBe(true);
    expect(loud()).toBe(false);
    await go(3000);
    expect(sdks.length).toBe(2);
    expect(p.status.state).toBe('ready');
  });

  it('重新整理後不會自己接著播', async () => {
    patch({ play: 'break' });
    await go(1000);
    p.stop();
    open();
    await go(5000);
    expect([loud(), m.playing]).toEqual([false, false]);
  });

  it('換別台播、登出：這台馬上停', async () => {
    patch({ play: 'break' });
    await go(1000);
    m = { ...m, device: '別台', cmd: m.cmd + 1, playing: false };
    await go(1000);
    expect([loud(), sdk().gone, taken]).toEqual([false, true, 1]);
  });

  it('Spotify 不給播：說明原因，後台不會停在播放中', async () => {
    apiError = new SpotifyError('premium', '這個 Spotify 帳號不是 Premium，不能播放');
    patch({ play: 'break' });
    await go(4000);
    expect(p.status).toEqual({ state: 'account', message: '這個 Spotify 帳號不是 Premium，不能播放' });
    expect(m.playing).toBe(false);
    apiError = null;
    patch({ play: 'break' });
    await go(1000);
    expect(p.status.state).toBe('playing');
  });

  it('這台還沒查到流程換段（剛封盤就按播放）：等一下就播，不會被取消', async () => {
    moment = 'wed:dark';
    patch({ play: 'break' });
    await go(2000);
    expect([loud(), m.playing]).toEqual([false, true]);
    moment = 'break';
    await go(1500);
    expect(loud()).toBe(true);
  });

  it('Spotify 還沒連上時按播放：連不上就取消，恢復後不會突然響', async () => {
    p.stop();
    sdkError = new SpotifyError('network', '載不到 Spotify 播放器，請檢查網路');
    open();
    await go(2000);
    patch({ play: 'break' });
    await go(6000);
    expect(m.playing).toBe(false);
    sdkError = null;
    await go(60_000);
    expect([p.status.state, loud()]).toEqual(['ready', false]);
    patch({ play: 'break' });
    await go(1500);
    expect(loud()).toBe(true);
  });

  it('帳號不是 Premium：按播放馬上取消，請人換帳號', async () => {
    sdk().emit('not_ready');
    sdk().emit('account_error');
    patch({ play: 'break' });
    await go(2500);
    expect(p.status.state).toBe('account');
    expect(m.playing).toBe(false);
  });

  it('按播放時 Spotify 剛好斷線：會自己重新連線，之後還能播', async () => {
    apiError = new SpotifyError('device', '找不到');
    patch({ play: 'break' });
    await go(1500);
    sdk().emit('not_ready');
    await go(20_000);
    expect(m.playing).toBe(false);
    expect(loud()).toBe(false);
    apiError = null;
    patch({ play: 'break' });
    await go(1500);
    expect(loud()).toBe(true);
  });

  it('連上後等不到 ready：重來一次', async () => {
    p.stop();
    connectOk = false;
    open();
    await go(5000);
    connectOk = true;
    await go(40_000);
    expect(p.status.state).toBe('ready');
  });

  it('播放器的指令沒有回來：還是聽得到暫停', async () => {
    patch({ play: 'break' });
    await go(1500);
    sdk().hang = true;
    for (let i = 0; i < 5; i++) patch({ skip: 1 });
    await go(1000);
    patch({ pause: true });
    await go(7000);
    expect(loud()).toBe(false);
  });

  it('Spotify 斷線但還有聲音：暫停照樣有效，沒反應就直接斷開', async () => {
    patch({ play: 'break' });
    await go(1500);
    sdk().emit('not_ready');
    expect(loud()).toBe(true);
    sdk().stuck = true;
    patch({ pause: true });
    await go(6000);
    expect(loud()).toBe(false);
    expect(sdks[0].gone).toBe(true);
  });

  it('連不上我們的伺服器時，有人從 Spotify app 按播放：也馬上停', async () => {
    patch({ play: 'break' });
    await go(1500);
    patch({ pause: true });
    await go(4000);
    online = false;
    moment = 'thu:open';
    sdk().volume = 1;
    sdk().set(true);
    await go(4000);
    expect(sdk().playing).toBe(false);
  });

  it('播到一半換播放清單：馬上換成新的', async () => {
    patch({ play: 'break' });
    await go(1500);
    m = { ...m, playlist: 'Z'.repeat(22) };
    await go(1500);
    expect([loud(), sdk().uri]).toEqual([true, `spotify:playlist:${'Z'.repeat(22)}`]);
  });

  it('斷線時有人按了播放：隔很久才連上，不會自己響；馬上連上的話照樣播', async () => {
    online = false;
    await go(3000);
    patch({ play: 'break' });
    await go(3000);
    online = true;
    await go(1500);
    expect(loud()).toBe(true);
    patch({ pause: true });
    await go(4000);
    online = false;
    await go(5000);
    patch({ play: 'break' });
    await go(600_000);
    online = true;
    await go(30_000);
    expect([loud(), m.playing]).toEqual([false, false]);
  });

  it('按播放後電腦馬上睡著：醒來不會接著播', async () => {
    patch({ play: 'break' });
    await go(1500);
    expect(loud()).toBe(true);
    sdk().set(false);
    vi.setSystemTime(Date.now() + 600_000);
    await go(200);
    patch({ skip: 1 });
    await go(20_000);
    expect([loud(), m.playing]).toEqual([false, false]);
    patch({ play: 'break' });
    await go(1500);
    expect(loud()).toBe(true);
  });

  it('換了一張放不出來的清單：說明原因，不會一直試，之後也不會自己響', async () => {
    patch({ play: 'break' });
    await go(1500);
    patch({ pause: true });
    m = { ...m, playlist: 'Z'.repeat(22) };
    await go(4000);
    apiError = new SpotifyError('list', '找不到');
    api = [];
    patch({ play: 'break' });
    await go(10_000);
    expect(api.filter((x) => x === 'PUT /me/player/play')).toHaveLength(1);
    expect(m.playing).toBe(false);
    expect(p.status).toEqual({ state: 'error', message: '找不到' });
    apiError = null;
    await go(60_000);
    expect([loud(), p.status.state]).toEqual([false, 'error']);
    patch({ play: 'break' });
    await go(1500);
    expect([loud(), p.status.state]).toEqual([true, 'playing']);
  });

  it('Spotify 那邊忘了這台電腦：換一個新的播放器，一直找不到就請人重新整理；之後再按一次就會播', async () => {
    apiError = new SpotifyError('device', '找不到');
    patch({ play: 'break' });
    await go(30_000);
    expect(sdks.length).toBe(2);
    expect(m.playing).toBe(false);
    expect(p.status).toEqual({ state: 'error', message: 'Spotify 找不到這台電腦，請重新整理這個頁面，再按播放' });
    apiError = null;
    await go(60_000);
    expect(loud()).toBe(false);
    patch({ play: 'break' });
    await go(1500);
    expect(loud()).toBe(true);
  });

  // 12/31 用真的帳號試出來的：按暫停之後就不能再播放
  it('暫停要過一下才真的停：不會當成沒反應而斷開，再按播放就接著播', async () => {
    register = 6000;
    await go(6000);
    patch({ play: 'break' });
    await go(1000);
    expect(loud()).toBe(true);
    sdk().lag = 700;
    for (let i = 0; i < 4; i++) {
      patch({ pause: true });
      await go(5000);
      expect([loud(), p.status.state]).toEqual([false, 'paused']);
      patch({ play: 'break' });
      await go(3000);
      expect([loud(), p.status.state]).toEqual([true, 'playing']);
    }
    expect(sdks.length).toBe(1);
    expect(api.filter((x) => x === 'PUT /me/player/play')).toHaveLength(1);
  });

  it('剛連上時 Spotify 還找不到這台電腦：等它登記好就播，不會一直換新的播放器', async () => {
    p.stop();
    sdks = [];
    register = 7000;
    open();
    await go(1500);
    patch({ play: 'break' });
    await go(2500);
    expect(p.status).toEqual({ state: 'connecting', message: '正在把聲音接到這台電腦' });
    expect(m.playing).toBe(true);
    await go(6000);
    expect([loud(), m.playing, sdks.length]).toEqual([true, true, 1]);
    expect(m.status?.trace).toContain('404 Device not found');
  });

  it('等 Spotify 找到這台電腦時按了暫停或流程換段：不會慢一步響起來', async () => {
    p.stop();
    register = 7000;
    open();
    await go(1500);
    patch({ play: 'break' });
    await go(3000);
    patch({ pause: true });
    await go(20_000);
    expect([loud(), m.playing]).toEqual([false, false]);
    p.stop();
    open();
    await go(1500);
    patch({ play: 'break' });
    await go(3000);
    moment = 'thu:open';
    await go(20_000);
    expect([loud(), m.playing]).toEqual([false, false]);
  });

  it('暫停後問不到狀態：照樣接著播', async () => {
    patch({ play: 'break' });
    await go(1000);
    sdk().amnesia = true;
    patch({ pause: true });
    await go(4000);
    patch({ play: 'break' });
    await go(2000);
    expect([loud(), sdks.length]).toEqual([true, 1]);
    expect(api.filter((x) => x === 'PUT /me/player/play')).toHaveLength(1);
  });

  it('接著播沒有反應：改成重新開始放', async () => {
    patch({ play: 'break' });
    await go(1000);
    patch({ pause: true });
    await go(4000);
    sdk().deaf = true;
    patch({ play: 'break' });
    await go(6000);
    expect([loud(), sdks.length]).toEqual([true, 1]);
    expect(api.filter((x) => x === 'PUT /me/player/play')).toHaveLength(2);
  });

  it('要重新登入時：歌停了也還是寫著要重新登入', async () => {
    patch({ play: 'break' });
    await go(1500);
    sdk().emit('not_ready');
    sdk().emit('authentication_error');
    sdk().set(false);
    await go(12_000);
    expect(p.status.state).toBe('login');
    expect(m.playing).toBe(false);
  });

  it('按播放後馬上按暫停：不會慢一步又響起來', async () => {
    patch({ play: 'break' });
    await go(1000);
    patch({ pause: true });
    patch({ play: 'break' });
    patch({ pause: true });
    await go(5000);
    expect([loud(), m.playing]).toEqual([false, false]);
  });

  it('瀏覽器擋住聲音：請人點一下，點過再按播放就會播', async () => {
    patch({ play: 'break' });
    await go(1000);
    sdk().emit('autoplay_failed');
    sdk().set(false);
    await go(4000);
    expect(p.status.state).toBe('click');
    expect(m.playing).toBe(false);
    p.activate();
    patch({ play: 'break' });
    await go(2000);
    expect(loud()).toBe(true);
  });
});
