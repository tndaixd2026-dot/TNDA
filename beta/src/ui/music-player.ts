// 負責播放的那個分頁：每秒回報一次、照後台的指令播放。
// 最重要的規則：流程走到下一段就停。連不上伺服器太久、有人從 Spotify app 按播放，也一樣停下來。
import type { MusicState, MusicStatus } from '../../shared/music.ts';
import { SpotifyError, type SdkOptions, type SdkPlayer, type SdkState, type SdkTrack } from './spotify.ts';

export interface PlayerDeps {
  /** 這個分頁的代號 */
  who: string;
  report: (status: MusicStatus) => Promise<MusicState>;
  patch: (p: Record<string, unknown>) => Promise<MusicState>;
  /** 流程現在在哪一段（musicMoment） */
  moment: () => string;
  /** 公開狀態的查詢有沒有在動：沒有的話 moment() 可能是舊的 */
  connected: () => boolean;
  /** 馬上重查一次公開狀態 */
  poke: () => void;
  createSdk: (o: SdkOptions) => Promise<SdkPlayer>;
  token: () => Promise<string>;
  api: (method: string, path: string, body?: unknown) => Promise<unknown>;
  /** 換成別台電腦播了 */
  onTaken: (m: MusicState) => void;
}

/** 連不上伺服器多久就先停：這段時間不知道流程走到哪，也沒辦法從別台電腦叫它停 */
export const LOST_MS = 30_000;
export const FADE_MS = 1500;
/** 按下播放後多久還沒有聲音，就當作沒有播成 */
const START_MS = 8000;
/** 按播放時 Spotify 還沒連上，或這台還沒查到流程已經換段：等一下，還是不行就取消，不會過了很久才突然響 */
const WAIT_MS = 4000;
/** 這麼久沒連上，這段時間裡按的播放就不算數（十秒沒回報，別台就看到「沒有電腦在播」） */
const GAP_MS = 10_000;
/** 播放器多久沒有連好就重來 */
const CONNECT_MS = 30_000;
const RETRY_MS = 10_000;
/** Spotify 說找不到這台電腦：剛連上時要過幾秒才登記好，最多等這麼久才換一個新的播放器 */
const FIND_MS = 9000;
/** 叫它接著放或開始放之後，多久要聽到聲音 */
const HEAR_MS = 3000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const within = <T>(p: Promise<T>, ms: number): Promise<T | undefined> => Promise.race([p.catch(() => undefined), sleep(ms).then(() => undefined)]);
/** 播放器的指令有時候不會回來：最多等三秒，不能卡住後面的「暫停」 */
const brief = <T>(p: Promise<T>) => within(p, 3000);

export class MusicPlayer {
  status: MusicStatus = { state: 'connecting' };
  private d: PlayerDeps;
  private sdk: SdkPlayer | null = null;
  private deviceId: string | null = null;
  private stopped = false;
  private reporting = false;
  /** 播放器說現在有在出聲 */
  private audible = false;
  /** 按播放時流程在哪一段；沒有要播＝null */
  private want: string | null = null;
  /** 做過的指令 */
  private done: { cmd: number; next: number; prev: number } | null = null;
  /** 還在等可以播的「播放」 */
  private asked: { cmd: number; at: number } | null = null;
  private loaded: string | null = null;
  /** 正在要求播的那一張清單：還沒播成也算，不能每秒重來一次 */
  private target: string | null = null;
  private volume = -1;
  private changedAt = 0;
  private lastOk = Date.now();
  private lastReport = Date.now();
  private silencing: Promise<void> | null = null;
  private retryAt = 0;
  private startRun = 0;
  private playRun = 0;
  /** 瀏覽器擋住聲音，要等人在這個分頁點一下 */
  private blocked = false;
  /** 上次按播放為什麼沒成功：重新連線後還要看得到 */
  private sticky = false;
  /** 正在把聲音接起來（可能要等 Spotify 認得這台電腦） */
  private starting = 0;
  /** 最近發生的事：真的出問題時，從後台的狀態就看得到原因。沒有帳號和憑證 */
  private trace: string[] = [];

  constructor(deps: PlayerDeps) {
    this.d = deps;
  }

  async start() {
    const run = ++this.startRun;
    const old = () => this.stopped || run !== this.startRun;
    this.drop();
    if (!this.sticky) this.status = { state: 'connecting' };
    this.retryAt = Date.now() + CONNECT_MS;
    try {
      await this.d.token();
      if (old()) return;
      const sdk = await this.d.createSdk({
        name: '期末提報後台',
        volume: 0,
        getOAuthToken: (cb) => void this.d.token().then(cb, (err) => !old() && this.fail(err)),
      });
      if (old()) return sdk.disconnect();
      this.sdk = sdk;
      this.listen(sdk);
      const ok = await within(sdk.connect(), CONNECT_MS / 2);
      if (!ok && !old() && !this.deviceId && this.retryAt !== Infinity) throw new SpotifyError('network', 'Spotify 播放器連不上，等一下會再試');
    } catch (err) {
      if (!old()) this.fail(err);
    }
  }

  /** 放開這個分頁：馬上停，不再回報 */
  stop() {
    this.stopped = true;
    this.want = null;
    this.drop();
  }

  private drop() {
    const sdk = this.sdk;
    this.sdk = null;
    this.deviceId = null;
    this.loaded = null;
    this.target = null;
    this.audible = false;
    sdk?.disconnect();
  }

  /** 瀏覽器規定要先在這個分頁點過一下，才可以出聲 */
  activate() {
    void this.sdk?.activateElement?.().catch(() => undefined);
    this.blocked = false;
    if (this.status.state === 'click') this.status = { state: this.deviceId ? 'ready' : 'connecting' };
  }

  /** 每秒叫一次 */
  async tick() {
    if (this.stopped) return;
    // 不等網路：流程一走到下一段就停；太久連不上伺服器也停；沒有要播卻有聲音（從 Spotify app 按的）也停
    if (this.want !== null && (this.want !== this.d.moment() || Date.now() - this.lastOk > LOST_MS)) await this.giveUp();
    else if (this.want === null && this.audible && !this.silencing) await this.silence();
    if (this.reporting || this.stopped) return;
    this.reporting = true;
    try {
      // 用送出的時間算：睡著前送出、醒來才收到的回覆是舊的
      const sent = Date.now();
      const m = await this.d.report(this.trace.length > 0 ? { ...this.status, trace: this.trace.join('｜') } : this.status).catch(() => null);
      if (this.stopped || !m) return;
      const gap = Date.now() - this.lastReport;
      this.lastReport = sent;
      if (this.d.connected()) this.lastOk = sent;
      if (m.device !== this.d.who) {
        this.stop();
        this.d.onTaken(m);
        return;
      }
      await this.follow(m, gap > GAP_MS);
    } finally {
      this.reporting = false;
    }
  }

  /** late＝剛剛有一段時間沒連上 */
  private async follow(m: MusicState, late: boolean) {
    const now = { cmd: m.cmd, next: m.next, prev: m.prev };
    if (!this.done) {
      this.done = now;
      // 重新整理之前正在播：不自己接著播，要再按一次
      if (m.playing) await this.tell(m.cmd);
      return;
    }
    const done = this.done;
    // 比較早送出、比較晚回來的
    if (m.cmd < done.cmd) return;

    // 「暫停」不管 Spotify 有沒有連好都要做
    if (!m.playing) {
      this.done = now;
      this.asked = null;
      this.want = null;
      if (m.cmd !== done.cmd) await this.silence();
      this.reconnect();
      return;
    }

    // 新的「播放」
    if (m.cmd !== done.cmd) {
      if (this.asked?.cmd !== m.cmd) this.asked = { cmd: m.cmd, at: Date.now() };
      const moment = this.d.moment();
      if (late || Date.now() - this.asked.at >= WAIT_MS || (!this.deviceId && this.retryAt === Infinity)) {
        this.done = now;
        this.asked = null;
        await this.giveUp();
      } else if (this.sdk && this.deviceId && this.d.connected() && m.moment === moment) {
        this.done = now;
        this.asked = null;
        void this.play(m, moment);
      } else {
        this.d.poke();
        this.reconnect();
      }
      return;
    }

    // 已經停了，但剛才沒連上、沒告訴後台
    if (this.want === null) {
      this.done = now;
      await this.tell(m.cmd);
      return;
    }

    // 正在播
    const skip = m.next - done.next - (m.prev - done.prev);
    this.done = now;
    if (this.target !== null && this.target !== listUri(m)) {
      void this.play(m, this.want);
      return;
    }
    if (skip !== 0) {
      this.changedAt = Date.now();
      await brief(this.skip(skip));
    }
    if (m.volume !== this.volume && this.want !== null) await this.setVolume(m.volume);
    // 沒有播成，或有人從 Spotify app 按了暫停：後台也改成暫停
    if (!this.audible && !this.starting && Date.now() - this.changedAt > START_MS) {
      this.note('沒有聲音，取消');
      await this.giveUp();
    }
    else if (!this.starting) this.reconnect();
  }

  private note(text: string) {
    const now = new Date();
    this.trace = [...this.trace, `${now.toTimeString().slice(3, 8)} ${text}`].slice(-14);
  }

  private async skip(n: number) {
    for (let i = 0; i < Math.min(5, Math.abs(n)) && this.want !== null && this.sdk; i++) await (n > 0 ? this.sdk.nextTrack() : this.sdk.previousTrack());
  }

  /** Spotify 斷線或沒連好：時間到了就重來。還有聲音時先不動它 */
  private reconnect() {
    if (!this.stopped && !this.audible && !this.deviceId && Date.now() > this.retryAt) void this.start();
  }

  private async play(m: MusicState, moment: string) {
    const run = ++this.playRun;
    const began = Date.now();
    /** 等的時候有人按了暫停、流程換段、又按了一次播放，或電腦睡著剛醒來 */
    const gone = () => this.stopped || run !== this.playRun || this.want !== moment || Date.now() - began > LOST_MS;
    this.want = moment;
    this.changedAt = Date.now();
    const uri = listUri(m);
    this.target = uri;
    this.sticky = false;
    this.starting = run;
    try {
      await this.silencing;
      if (gone()) return;
      if (await this.resume(m, uri, gone)) return this.note('接著播');
      if (gone()) return;
      await this.launch(m, uri, gone);
    } catch (err) {
      if (this.stopped || run !== this.playRun) return;
      this.note(`播不出來 ${err instanceof SpotifyError ? err.detail || err.problem : String(err)}`);
      this.fail(err);
      if (this.want !== null) await this.giveUp();
    } finally {
      if (this.starting === run) this.starting = 0;
      if (run === this.playRun) this.changedAt = Date.now();
    }
  }

  /** 同一張清單暫停過：在這台直接接著放，不用經過 Spotify 的伺服器。回傳 false＝接不起來，要重新開始放 */
  private async resume(m: MusicState, uri: string, gone: () => boolean): Promise<boolean> {
    const sdk = this.sdk;
    if (!sdk || !this.deviceId || this.loaded !== uri) return false;
    const cur = await within(sdk.getCurrentState(), 2000);
    if (gone() || this.sdk !== sdk) return false;
    // 有人從 Spotify app 換成別的清單了
    if (cur?.context?.uri && cur.context.uri !== uri) return false;
    await this.setVolume(m.volume);
    if (gone() || this.sdk !== sdk) return false;
    if (!cur || cur.paused) await brief(sdk.resume());
    const ok = await this.heard(sdk, gone);
    if (!ok) this.note(cur ? '接著播沒有聲音' : '接著播：沒有歌');
    return ok;
  }

  /** 叫 Spotify 在這台從頭放這張清單 */
  private async launch(m: MusicState, uri: string, gone: () => boolean) {
    for (let fresh = false; ; fresh = true) {
      const until = Date.now() + FIND_MS;
      for (let wait = 500; !gone(); wait = Math.min(2000, wait * 2)) {
        const { sdk, deviceId } = this;
        if (!sdk || !deviceId) break;
        await this.setVolume(m.volume);
        if (gone()) return;
        try {
          await this.d.api('PUT', `/me/player/play?device_id=${deviceId}`, { context_uri: uri });
          this.loaded = uri;
          if (gone()) return;
          this.note('開始播');
          // 播完從頭再放，不要接到 Spotify 推薦的歌
          void this.d.api('PUT', `/me/player/repeat?state=context&device_id=${deviceId}`).catch(() => undefined);
          if (!(await this.heard(sdk, gone)) && !gone() && this.sdk === sdk) {
            this.note('叫了還沒出聲，再推一下');
            await brief(sdk.resume());
          }
          return;
        } catch (err) {
          if (gone()) return;
          if (!(err instanceof SpotifyError) || err.problem !== 'device') throw err;
          this.note(err.detail || '找不到這台');
          if (Date.now() + wait > until) break;
          // 先跟 Spotify 說要用這台，再等它登記好。不要急著換新的播放器：新的一樣要重新登記，會一直找不到
          if (!this.audible) this.status = { state: 'connecting', message: '正在把聲音接到這台電腦' };
          await this.d.api('PUT', '/me/player', { device_ids: [deviceId], play: false }).catch(() => undefined);
          await sleep(wait);
        }
      }
      if (gone()) return;
      if (fresh) throw new SpotifyError('device', 'Spotify 找不到這台電腦，請重新整理這個頁面，再按播放');
      this.note('換一個新的播放器');
      await this.start();
      this.target = uri;
      for (const by = Date.now() + 8000; !this.deviceId && Date.now() < by && !gone(); ) await sleep(200);
    }
  }

  /** 等到真的出聲。有時候事件比較慢，直接問播放器 */
  private async heard(sdk: SdkPlayer, gone: () => boolean): Promise<boolean> {
    for (const by = Date.now() + HEAR_MS; Date.now() < by && !gone() && this.sdk === sdk; await sleep(150)) {
      if (this.audible) return true;
      const s = await within(sdk.getCurrentState(), 500);
      if (s && !s.paused && this.sdk === sdk) {
        this.seen(s);
        return true;
      }
    }
    return this.audible;
  }

  private async setVolume(v: number) {
    this.volume = v;
    if (this.sdk) await brief(this.sdk.setVolume(v / 100));
  }

  /** 自己停下來，並且告訴後台 */
  private async giveUp() {
    const cmd = this.done?.cmd;
    this.want = null;
    await this.silence();
    if (cmd !== undefined && !this.stopped) await this.tell(cmd);
  }

  /** 只有後台還停在這個指令時才改成暫停：這中間可能有人又按了播放 */
  private async tell(cmd: number) {
    const m = await this.d.patch({ pause: true, cmd }).catch(() => null);
    // 自己送的暫停不用再做一次
    if (m && this.done && !m.playing && m.cmd === cmd + 1 && this.done.cmd === cmd) this.done.cmd = m.cmd;
  }

  /** 漸弱後暫停。暫停不了就直接斷開 */
  private silence(): Promise<void> {
    this.silencing ??= this.fadeOut().finally(() => (this.silencing = null));
    return this.silencing;
  }

  private async fadeOut() {
    const sdk = this.sdk;
    if (!sdk) return;
    const from = Math.max(0, this.volume) / 100;
    const start = Date.now();
    // 用時間算，不數次數：分頁在背景時計時器一秒才跑一次
    while (this.audible && Date.now() - start < FADE_MS) {
      await within(sdk.setVolume(from * (1 - (Date.now() - start) / FADE_MS)), 500);
      await sleep(100);
    }
    this.volume = -1;
    await within(sdk.setVolume(0), 500);
    // 真的 Spotify 說好了之後，過一下才會變成暫停的樣子：等它，不要馬上當作沒反應就斷開（重新連線後會找不到這台）
    let quiet = false;
    for (let i = 0; i < 2 && !quiet && this.sdk === sdk; i++) {
      await within(sdk.pause(), 1500);
      quiet = await this.hushed(sdk);
    }
    if (this.sdk !== sdk) return;
    if (!quiet) {
      this.note('暫停沒反應，斷開');
      this.drop();
      this.retryAt = 0;
      this.status = { state: 'connecting' };
    } else if (this.status.state === 'playing') this.status = { ...this.status, state: 'paused' };
    this.audible = false;
  }

  /** 等到播放器真的停了 */
  private async hushed(sdk: SdkPlayer): Promise<boolean> {
    for (const by = Date.now() + 1500; ; await sleep(150)) {
      if (!this.audible) return true;
      const s = await within(sdk.getCurrentState(), 500);
      if (s === null || s?.paused) return true;
      if (Date.now() >= by || this.sdk !== sdk) return false;
    }
  }

  /** 播放器現在的樣子：有沒有聲音、哪一首 */
  private seen(s: SdkState | null) {
    const was = this.audible;
    this.audible = s !== null && !s.paused;
    if (was !== this.audible) this.changedAt = Date.now();
    if (this.audible) this.blocked = false;
    // 要人處理的問題（重新登入、換帳號）還在：不要被歌名蓋掉，不然看起來正常卻怎麼按都不會播
    if (this.retryAt === Infinity && this.audible && this.deviceId) this.retryAt = 0;
    if (this.blocked || this.retryAt === Infinity || (this.sticky && !this.audible)) return;
    const t = s?.track_window?.current_track;
    if (t) this.status = { state: this.audible ? 'playing' : 'paused', ...songOf(t) };
    else if (was) this.status = { state: 'ready' };
  }

  private listen(sdk: SdkPlayer) {
    const on = <T>(event: string, cb: (x: T) => void) =>
      sdk.addListener(event, (x: T) => {
        if (!this.stopped && this.sdk === sdk) cb(x);
      });
    on<{ device_id: string }>('ready', (e) => {
      this.deviceId = e.device_id;
      this.note('連上');
      // 斷線一下又連上，歌還在放
      if (this.audible) return;
      this.loaded = null;
      this.retryAt = 0;
      if (this.sticky) return;
      this.status = { state: touched() ? 'ready' : 'click' };
    });
    on('not_ready', () => {
      // 可能還在放已經下載的那一段：有沒有聲音由 player_state_changed 決定
      this.deviceId = null;
      this.note('斷線');
      this.retryAt = Date.now() + RETRY_MS;
      if (!this.audible && !this.sticky) this.status = { state: 'connecting' };
    });
    on<SdkState | null>('player_state_changed', (s) => this.seen(s));
    on('autoplay_failed', () => {
      this.note('瀏覽器擋住聲音');
      if (this.retryAt !== Infinity) {
        this.blocked = true;
        this.status = { state: 'click' };
      }
      void this.giveUp();
    });
    on('initialization_error', () => this.fail(new SpotifyError('browser', '這個瀏覽器不能播 Spotify，請改用電腦上的 Chrome 或 Edge')));
    on('authentication_error', () => this.fail(new SpotifyError('login', '請重新連接 Spotify')));
    on('account_error', () => this.fail(new SpotifyError('premium', '這個 Spotify 帳號不是 Premium，不能播放')));
    on<{ message?: string }>('playback_error', (e) => {
      this.note(`播放錯誤 ${e?.message ?? ''}`);
      if (this.status.state !== 'playing' && this.retryAt !== Infinity) this.status = { state: 'error', message: '這首歌播不出來，再按一次播放或跳下一首' };
    });
  }

  private fail(err: unknown) {
    if (this.stopped) return;
    const problem = err instanceof SpotifyError ? err.problem : 'network';
    const message = err instanceof SpotifyError ? err.message : 'Spotify 出了問題，等一下會再試';
    // 還在放的時候網路斷一下：畫面照樣顯示現在這首
    if (!this.audible || problem !== 'network') this.status = { state: problem === 'login' ? 'login' : problem === 'premium' || problem === 'denied' ? 'account' : 'error', message };
    // 說明留著給人看，播放器留著：下次按的時候 Spotify 可能就認得這台了
    this.sticky = problem === 'device' || problem === 'list' || problem === 'busy';
    if (this.sticky) return;
    // 登入、帳號、瀏覽器的問題要人處理；其他的會自己再試
    this.retryAt = problem === 'login' || problem === 'premium' || problem === 'denied' || problem === 'browser' ? Infinity : Date.now() + RETRY_MS;
  }
}

/** 目前這首歌：歌名、歌手、專輯和封面（挑夠大又不會太大的那張） */
function songOf(t: SdkTrack): Pick<MusicStatus, 'title' | 'artist' | 'album' | 'cover' | 'link'> {
  const covers = [...(t.album?.images ?? [])].sort((a, b) => (b.width ?? 0) - (a.width ?? 0));
  const id = t.linked_from?.id ?? t.id;
  return {
    title: t.name,
    artist: t.artists.map((a) => a.name).join('、'),
    ...(t.album?.name ? { album: t.album.name } : {}),
    ...(covers[0] ? { cover: covers[0].url } : {}),
    ...(id ? { link: `https://open.spotify.com/track/${id}` } : {}),
  };
}

const listUri = (m: MusicState) => `spotify:playlist:${m.playlist}`;
const touched = () => typeof navigator === 'undefined' || (navigator as { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive !== false;
