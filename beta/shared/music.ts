// 背景音樂：開場前、中場休息、散場時放 Spotify。流程走到下一段就自己停，不會在報告或頒獎時響起來。
import { COURSE_IDS, type PublicState } from './types.ts';

/** 後台看到的狀態（lab_admin_music）。Spotify 的登入資料只留在播放的那台電腦，不在這裡 */
export interface MusicState {
  /** Spotify 應用程式的 Client ID：公開的識別碼，不是密鑰 */
  clientId: string | null;
  /** 播放清單的 id（連結裡的那 22 個字） */
  playlist: string | null;
  playing: boolean;
  /** 按播放時流程在哪一段（musicMoment） */
  moment: string | null;
  /** 每按一次播放、暫停就 +1 */
  cmd: number;
  volume: number;
  /** 下一首、上一首累計按了幾次 */
  next: number;
  prev: number;
  /** 負責播放的那個分頁 */
  device: string | null;
  /** 負責播放的分頁還開著、有連線 */
  online: boolean;
  status: MusicStatus | null;
}

/** 播放的電腦回報的 */
export interface MusicStatus {
  state: 'connecting' | 'login' | 'account' | 'click' | 'ready' | 'playing' | 'paused' | 'error';
  title?: string;
  artist?: string;
  album?: string;
  /** 專輯封面的網址（Spotify 的圖） */
  cover?: string;
  /** 這首歌在 Spotify 的網址 */
  link?: string;
  message?: string;
  /** 播放器最近發生的事（查問題用） */
  trace?: string;
}

/** 主持人比第一組早 5 分鐘開場（13:00 開場、13:05 第一組） */
export const OPENING_MS = 5 * 60_000;

/** 流程現在在哪一段。音樂只在按播放的那一段裡放，這個值一變就停 */
export function musicMoment(pub: PublicState, now: number): string {
  if (pub.stage.mode !== 'market') return pub.stage.mode;
  const courses = inUse(pub);
  const running = courses.find((c) => c.phase === 'open' || c.phase === 'dark');
  if (running) return `${running.course}:${running.phase}`;
  if (courses.length > 0 && !courses.some((c) => c.phase === 'pending')) return 'closed';
  const half = courses.some((c) => c.phase === 'closed');
  return now < quietAt(pub) ? (half ? 'break' : 'before') : half ? 'break-over' : 'opening';
}

/** 開場前、中場休息時：音樂最晚幾點會自己停（沒有排時間＝Infinity） */
export function quietAt(pub: PublicState): number {
  const courses = inUse(pub);
  const start = Math.min(...courses.filter((c) => c.phase === 'pending').map((c) => pub.event.startAt[c.course] ?? Infinity));
  return courses.some((c) => c.phase === 'closed') ? start : start - OPENING_MS;
}

/** 沒有名單的那一場不算 */
const inUse = (pub: PublicState) => COURSE_IDS.map((c) => pub.courses[c]).filter((c) => c.students > 0 || c.phase !== 'pending');

/** 本來就會放音樂的三段：其他時候按播放要先確認，大螢幕也只在這三段放專輯封面 */
export const isMusicTime = (moment: string) => moment === 'before' || moment === 'break' || moment === 'end';

/** 大螢幕上「現在播放」的歌（lab_now_playing，公開） */
export interface Song {
  title: string;
  artist?: string;
  album?: string;
  cover?: string;
  link?: string;
}

const LABEL: Record<string, string> = {
  before: '開場前',
  guide: '投資說明',
  opening: '開場時間',
  break: '中場休息',
  'break-over': '中場結束',
  closed: '封盤後',
  awards: '頒獎',
  summary: '業師總結',
  end: '散場',
};
export const momentLabel = (moment: string) => LABEL[moment] ?? (moment.endsWith(':dark') ? '暗盤' : '報告中');
