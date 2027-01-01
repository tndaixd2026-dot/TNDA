// 學生登入後先看哪一頁（shared/first-tab.ts）
import { describe, expect, it } from 'vitest';
import { firstTab } from '../shared/first-tab.ts';
import type { MeState, Phase, PublicState } from '../shared/types.ts';

const at = (s: string) => Date.parse(`${s}:00+08:00`);
const pub = (wed: Phase = 'pending', event: Partial<PublicState['event']> = {}) =>
  ({
    courses: { wed: { phase: wed }, thu: { phase: 'pending' } },
    event: {
      placementOpen: true,
      placementCloseAt: at('2027-01-11T12:00'),
      peerOpenAt: at('2027-01-08T09:00'),
      peerCloseAt: at('2027-01-12T23:59'),
      startAt: { wed: at('2027-01-14T13:00'), thu: at('2027-01-14T15:00') },
      ...event,
    },
  }) as unknown as PublicState;
const me = { courses: { wed: {} } } as unknown as MeState;
const JAN5 = at('2027-01-05T10:00');
const JAN9 = at('2027-01-09T10:00');

describe('學生登入後先看哪一頁', () => {
  it('互評開放以後，還沒填道具的組先看道具，填完才先看互評', () => {
    expect(firstTab(pub(), me, JAN9, true, 1)).toBe('place');
    expect(firstTab(pub(), me, JAN9, false, 1)).toBe('peer');
    expect(firstTab(pub(), me, JAN9, false, 0)).toBe('peer');
  });
  it('互評開放之前都先看道具', () => {
    expect(firstTab(pub(), me, JAN5, true, 0)).toBe('place');
    expect(firstTab(pub(), me, JAN5, false, 0)).toBe('place');
  });
  it('道具截止或助教停止收件：沒填的組也先看互評', () => {
    expect(firstTab(pub(), me, at('2027-01-11T12:00'), true, 1)).toBe('peer');
    expect(firstTab(pub('pending', { placementOpen: false }), me, JAN9, true, 1)).toBe('peer');
  });
  it('活動當天看投資；互評被單獨延長的人先看互評；開盤以後一律看投資', () => {
    const day = at('2027-01-14T12:30');
    expect(firstTab(pub(), me, day, true, 0)).toBe('invest');
    expect(firstTab(pub('pending', { placementCloseAt: at('2027-01-20T12:00') }), me, day, true, 0)).toBe('invest');
    expect(firstTab(pub(), me, day, false, 1)).toBe('peer');
    expect(firstTab(pub('open'), me, day, true, 1)).toBe('invest');
  });
});
