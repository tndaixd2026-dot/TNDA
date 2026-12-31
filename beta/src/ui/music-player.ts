// 負責播放的那個分頁：每秒回報一次、照後台的指令播放。
// 最重要的規則：流程走到下一段就停。連不上伺服器太久、有人從 Spotify app 按播放，也一樣停下來。
import type { MusicState, MusicStatus } from '../../shared/music.ts';
import { SpotifyError, type SdkOptions, type SdkPlayer, type SdkState } from './spotify.ts';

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
  api: (method: string, path: string, body?: unknown) => Promise<void>;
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
      const m = await this.d.report(this.status).catch(() => null);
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
    if (!this.audible && Date.now() - this.changedAt > START_MS) await this.giveUp();
    else this.reconnect();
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
    const old = () => this.stopped || run !== this.playRun || this.want !== moment || !this.sdk || !this.deviceId || Date.now() - began > LOST_MS;
    this.want = moment;
    this.changedAt = Date.now();
    const uri = listUri(m);
    this.target = uri;
    this.sticky = false;
    try {
      await this.silencing;
      if (old()) return;
      await this.setVolume(m.volume);
      if (old()) return;
      const cur = await within(this.sdk!.getCurrentState(), 2000);
      if (old()) return;
      if (cur && this.loaded === uri && cur.context?.uri === uri) {
        if (cur.paused) await brief(this.sdk!.resume());
      } else {
        for (let attempt = 0; ; attempt++) {
          try {
            await this.d.api('PUT', `/me/player/play?device_id=${this.deviceId}`, { context_uri: uri });
            break;
          } catch (err) {
            if (old()) return;
            // 剛連上時 Spotify 有時候還找不到這台電腦
            if (!(err instanceof SpotifyError) || err.problem !== 'device' || attempt === 2) throw err;
            await sleep(1000);
            if (old()) return;
          }
        }
        this.loaded = uri;
        // 播完從頭再放，不要接到 Spotify 推薦的歌
        if (!old()) void this.d.api('PUT', `/me/player/repeat?state=context&device_id=${this.deviceId}`).catch(() => undefined);
      }
      this.changedAt = Date.now();
    } catch (err) {
      if (this.stopped || run !== this.playRun) return;
      this.fail(err);
      if (this.want !== null) await this.giveUp();
    }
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
    await within(sdk.pause(), 2000);
    const s = await within(sdk.getCurrentState(), 2000);
    if (this.sdk !== sdk) return;
    if (this.audible && (s === undefined || (s && !s.paused))) {
      this.drop();
      this.retryAt = 0;
      this.status = { state: 'connecting' };
    } else if (this.status.state === 'playing') this.status = { ...this.status, state: 'paused' };
    this.audible = false;
  }

  private listen(sdk: SdkPlayer) {
    const on = <T>(event: string, cb: (x: T) => void) =>
      sdk.addListener(event, (x: T) => {
        if (!this.stopped && this.sdk === sdk) cb(x);
      });
    on<{ device_id: string }>('ready', (e) => {
      this.deviceId = e.device_id;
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
      this.retryAt = Date.now() + RETRY_MS;
      if (!this.audible && !this.sticky) this.status = { state: 'connecting' };
    });
    on<SdkState | null>('player_state_changed', (s) => {
      const was = this.audible;
      this.audible = s !== null && !s.paused;
      if (was !== this.audible) this.changedAt = Date.now();
      if (this.audible) this.blocked = false;
      // 要人處理的問題（重新登入、換帳號）還在：不要被歌名蓋掉，不然看起來正常卻怎麼按都不會播
      if (this.retryAt === Infinity && this.audible && this.deviceId) this.retryAt = 0;
      if (this.blocked || this.retryAt === Infinity || (this.sticky && !this.audible)) return;
      const t = s?.track_window?.current_track;
      if (t) this.status = { state: this.audible ? 'playing' : 'paused', title: t.name, artist: t.artists.map((a) => a.name).join('、') };
      else if (was) this.status = { state: 'ready' };
    });
    on('autoplay_failed', () => {
      if (this.retryAt !== Infinity) {
        this.blocked = true;
        this.status = { state: 'click' };
      }
      void this.giveUp();
    });
    on('initialization_error', () => this.fail(new SpotifyError('browser', '這個瀏覽器不能播 Spotify，請改用電腦上的 Chrome 或 Edge')));
    on('authentication_error', () => this.fail(new SpotifyError('login', '請重新連接 Spotify')));
    on('account_error', () => this.fail(new SpotifyError('premium', '這個 Spotify 帳號不是 Premium，不能播放')));
    on('playback_error', () => {
      if (this.status.state !== 'playing' && this.retryAt !== Infinity) this.status = { state: 'error', message: '這首歌播不出來，再按一次播放或跳下一首' };
    });
  }

  private fail(err: unknown) {
    if (this.stopped) return;
    const problem = err instanceof SpotifyError ? err.problem : 'network';
    const message = err instanceof SpotifyError ? err.message : 'Spotify 出了問題，等一下會再試';
    // 還在放的時候網路斷一下：畫面照樣顯示現在這首
    if (!this.audible || problem !== 'network') this.status = { state: problem === 'login' ? 'login' : problem === 'premium' || problem === 'denied' ? 'account' : 'error', message };
    if (problem === 'device') {
      // 這台在 Spotify 那邊不見了，自己不會知道：換一個新的播放器，說明留著給人看
      this.sticky = true;
      this.drop();
      this.retryAt = 0;
      return;
    }
    this.sticky = false;
    // 登入、帳號、瀏覽器的問題要人處理；其他的會自己再試
    this.retryAt = problem === 'login' || problem === 'premium' || problem === 'denied' || problem === 'browser' ? Infinity : Date.now() + RETRY_MS;
  }
}

const listUri = (m: MusicState) => `spotify:playlist:${m.playlist}`;
const touched = () => typeof navigator === 'undefined' || (navigator as { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive !== false;
