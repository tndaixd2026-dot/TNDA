// 學生登入後先看哪一個分頁。自己按過分頁的人不會被帶走（Home.tsx）。
import { placementOpenAt } from './placement.ts';
import { COURSE_IDS, type MeState, type PublicState } from './types.ts';

export type StudentTab = 'invest' | 'place' | 'peer';

/**
 * 自己的場次開盤過（開盤中、封盤、揭曉）先看投資。
 * 都還沒開盤：還在收道具、自己有一組沒填，先看道具；再來是互評；都不用填才回到道具或投資。
 *   unplaced：自己有一組還沒填道具；還沒問到資料就當作沒填，問到了再換
 *   peerTodo：互評還有幾堂沒送。大家都截止了、助教替他延長的人，也要先看到互評
 */
export function firstTab(pub: PublicState, me: MeState, now: number, unplaced: boolean, peerTodo: number): StudentTab {
  if (COURSE_IDS.some((c) => me.courses[c] && pub.courses[c].phase !== 'pending')) return 'invest';
  const start = pub.event.startAt.wed ?? pub.event.startAt.thu;
  // 活動當天（開始前 12 小時起）大家是來投資的，道具也早就截止了
  const placing = placementOpenAt({ open: pub.event.placementOpen, closeAt: pub.event.placementCloseAt }, now) && (start === null || now < start - 12 * 3600_000);
  if (placing && unplaced) return 'place';
  if (peerTodo > 0 || (now >= pub.event.peerOpenAt && now < pub.event.peerCloseAt)) return 'peer';
  return placing ? 'place' : 'invest';
}
