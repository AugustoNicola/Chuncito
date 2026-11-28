import { describe, expect, it } from 'vitest';
import { YAKU_NAMES } from './yakuNames';
import { YAKU_ORDER, inYakuOrder } from './yakuOrder';

describe('the yaku order', () => {
  it('lists every yaku exactly once', () => {
    expect(new Set(YAKU_ORDER).size).toBe(YAKU_ORDER.length);
    expect([...YAKU_ORDER].sort()).toEqual(Object.keys(YAKU_NAMES).sort());
  });

  it('sorts a hand by it, anything unknown last in the order it came', () => {
    const hand = [{ yaku: 'dora' }, { yaku: 'mystery' }, { yaku: 'pinfu' }, { yaku: 'riichi' }];
    expect(inYakuOrder(hand).map((y) => y.yaku)).toEqual(['riichi', 'pinfu', 'dora', 'mystery']);
  });
});
