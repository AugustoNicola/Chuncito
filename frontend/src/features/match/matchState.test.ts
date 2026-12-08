import { describe, expect, it } from 'vitest';
import {
  DEFAULT_UMA, type HandInput, type MatchConfig, type MatchState,
  LEFTOVER_NOTE, adjustScore, adjustScores, advanceRoundManually, createMatch, endMatchManually,
  IMPORTED_NOTE, bestHand, canSaveAsEast, handValue, timelineOf, continueAsSouth, enteredMatch, enteredScoresProblem, isAllLast, maxLevel, potOnTable, recordHand, saveAsEast, standingsOverTime, toggleRiichi, undoLastHand,
} from './matchState';
import { enterPlayedMatch, fourPlayerConfig, nameOfTest, playEverything } from './testMatches';
import { fromRows, toRows } from './rows';
import {
  type Delta, type ManualShape, MANUAL_FU, MANUAL_HAN, baseFromResult, basePoints, levelFor,
  manualReachable,
  MP_BONUS, matchResults, mpOf, paymentFor, placeLabel, placements, placesOf, resultLabel,
} from './scoring';
import { dealerOf, diceTotalsFor, seatWindOf } from './seats';
import type { Seat } from './seats';

const config = (over: Partial<MatchConfig> = {}): MatchConfig => ({
  players: 4,
  redFives: true,
  rules: [],
  length: 'south',
  startingPoints: 25000,
  targetScore: 30000,
  goalScore: 30000,
  uma: DEFAULT_UMA,
  seats: [
    { playerId: null, name: 'A' }, { playerId: null, name: 'B' },
    { playerId: null, name: 'C' }, { playerId: null, name: 'D' },
  ],
  emptySide: null,
  tiktok: false,
  ...over,
});

const start = (over: Partial<MatchConfig> = {}) => createMatch(config(over));

/** A manual win, so the tests never need the engine. */
const win = (winner: Seat, dealer: Seat, opts: {
  mode?: 'ron' | 'tsumo'; dealIn?: Seat | null; han?: number; fu?: number; open?: boolean | null;
} = {}): HandInput => {
  const mode = opts.mode ?? 'ron';
  const han = opts.han ?? 3;
  const fu = opts.fu ?? 30;
  const base = basePoints(han, fu);
  return {
    kind: 'win', mode, dealIn: opts.dealIn ?? null,
    wins: [{
      winner,
      value: {
        source: 'manual', payment: paymentFor(base, winner === dealer, mode),
        han, fu, level: levelFor(han, fu), basePoints: base, open: opts.open === undefined ? false : opts.open,
      },
    }],
  };
};

/** A ron won by several players off one discard. */
const multiRon = (dealIn: Seat, dealer: Seat, winners: readonly Seat[],
                  han = 3, fu = 30): HandInput => ({
  kind: 'win', mode: 'ron', dealIn,
  wins: winners.map((winner) => ({
    winner,
    value: {
      source: 'manual' as const,
      payment: paymentFor(basePoints(han, fu), winner === dealer, 'ron'),
      han, fu, level: levelFor(han, fu), basePoints: basePoints(han, fu), open: false,
    },
  })),
});

const play = (state: MatchState, input: HandInput): MatchState => recordHand(state, input).state;

const total = (s: MatchState) => s.scores.reduce((a, b) => a + b, 0);

describe('seats and winds', () => {
  it('starts with seat 0 dealing East 1', () => {
    expect(dealerOf({ wind: 'este', number: 1 }, 4)).toBe(0);
    expect(seatWindOf(0, { wind: 'este', number: 1 }, 4)).toBe('este');
    expect(seatWindOf(3, { wind: 'este', number: 1 }, 4)).toBe('norte');
  });

  it('passes the dealership one seat per round, across winds', () => {
    expect(dealerOf({ wind: 'este', number: 4 }, 4)).toBe(3);
    expect(dealerOf({ wind: 'sur', number: 1 }, 4)).toBe(0);
    expect(dealerOf({ wind: 'sur', number: 3 }, 4)).toBe(2);
  });

  it('makes the dealer East and reads the other winds off the seat', () => {
    const round = { wind: 'sur' as const, number: 2 };
    expect(dealerOf(round, 4)).toBe(1);
    expect(seatWindOf(1, round, 4)).toBe('este');
    expect(seatWindOf(2, round, 4)).toBe('sur');
    expect(seatWindOf(0, round, 4)).toBe('norte');
  });

  it('counts the dice from the dealer round in turn order', () => {
    expect(diceTotalsFor('este', 4)).toEqual([1, 5, 9]);
    expect(diceTotalsFor('sur', 4)).toEqual([2, 6, 10]);
    expect(diceTotalsFor('oeste', 4)).toEqual([3, 7, 11]);
    expect(diceTotalsFor('norte', 4)).toEqual([4, 8, 12]);
  });
});

describe('scoring arithmetic', () => {
  it('prices every yakuman multiple, the open tail included', () => {
    expect(baseFromResult('yakuman', 13, 0)).toBe(8000);
    expect(baseFromResult('dobleYakuman', 26, 0)).toBe(16000);
    expect(baseFromResult('4xYakuman', 52, 0)).toBe(32000);
  });

  it('computes base points from han and fu', () => {
    expect(basePoints(1, 30)).toBe(240);
    expect(basePoints(3, 30)).toBe(960);
    expect(basePoints(4, 30)).toBe(1920);   // not a mangan: no kiriage
    expect(basePoints(4, 40)).toBe(2000);   // capped
    expect(basePoints(5, 20)).toBe(2000);
    expect(basePoints(6, 20)).toBe(3000);
    expect(basePoints(13, 20)).toBe(8000);
  });

  it('names the limit a han/fu pair reaches', () => {
    expect(levelFor(3, 30)).toBe('sinNombre');
    expect(levelFor(4, 30)).toBe('sinNombre');
    expect(levelFor(4, 40)).toBe('mangan');
    expect(levelFor(7, 30)).toBe('haneman');
    expect(levelFor(13, 30)).toBe('kazoeYakuman');
  });

  it('rounds payments up to the nearest hundred', () => {
    // 3 han 30 fu: base 960, non-dealer ron 3840 -> 3900.
    expect(paymentFor(960, false, 'ron')).toEqual({ kind: 'ron', total: 3900 });
    expect(paymentFor(960, true, 'ron')).toEqual({ kind: 'ron', total: 5800 });
    expect(paymentFor(960, false, 'tsumo')).toEqual({ kind: 'tsumo', nonDealer: 1000, dealer: 2000 });
    expect(paymentFor(2000, true, 'tsumo')).toEqual({ kind: 'tsumoDealer', each: 4000 });
  });
});

describe('recording wins', () => {
  it('moves points from the discarder on a ron and keeps the table at 100k', () => {
    const s = play(start(), win(1, 0, { mode: 'ron', dealIn: 2, han: 3, fu: 30 }));
    expect(s.scores[1]).toBe(25000 + 3900);
    expect(s.scores[2]).toBe(25000 - 3900);
    expect(total(s)).toBe(100000);
  });

  it('charges the dealer more on a non-dealer tsumo', () => {
    const s = play(start(), win(1, 0, { mode: 'tsumo', han: 3, fu: 30 }));
    expect(s.scores[0]).toBe(25000 - 2000);  // dealer
    expect(s.scores[2]).toBe(25000 - 1000);
    expect(s.scores[1]).toBe(25000 + 4000);
    expect(total(s)).toBe(100000);
  });

  it('charges everyone equally on a dealer tsumo', () => {
    const s = play(start(), win(0, 0, { mode: 'tsumo', han: 4, fu: 40 }));
    expect(s.scores[0]).toBe(25000 + 12000);
    for (const seat of [1, 2, 3] as Seat[]) expect(s.scores[seat]).toBe(25000 - 4000);
  });
});

describe('dealer repeats, honba and the round marker', () => {
  it('repeats the dealer and adds a honba when the dealer wins', () => {
    const s = play(start(), win(0, 0, { dealIn: 1 }));
    expect(s.round).toEqual({ wind: 'este', number: 1 });
    expect(s.honba).toBe(1);
  });

  it('passes the dealership and clears the honba when anyone else wins', () => {
    let s = play(start(), win(0, 0, { dealIn: 1 }));   // honba 1
    s = play(s, win(2, 0, { dealIn: 1 }));
    expect(s.round).toEqual({ wind: 'este', number: 2 });
    expect(s.honba).toBe(0);
  });

  it('charges 300 per honba on a ron', () => {
    let s = play(start(), win(0, 0, { dealIn: 1 }));   // honba 1
    const before = s.scores[2];
    s = play(s, win(2, 0, { dealIn: 1, han: 3, fu: 30 }));
    expect(s.scores[2]).toBe(before + 3900 + 300);
  });

  it('charges 100 per honba from each player on a tsumo', () => {
    // Dealer rons 3 han 30 fu off seat 1 (5800), then tsumos the same hand on
    // one honba: 2000 each from the formula, plus 100 for the counter.
    let s = play(start(), win(0, 0, { dealIn: 1 }));
    s = play(s, win(0, 0, { mode: 'tsumo', han: 3, fu: 30 }));
    expect(s.honba).toBe(2);
    expect(s.scores[1]).toBe(25000 - 5800 - (2000 + 100));
  });

  it('rolls East 4 into South 1', () => {
    let s = start();
    for (let i = 0; i < 4; i++) s = play(s, win(((i + 1) % 4) as Seat, i as Seat, { dealIn: 0 }));
    expect(s.round).toEqual({ wind: 'sur', number: 1 });
  });
});

describe('riichi sticks', () => {
  it('takes the 1000 the moment riichi is declared', () => {
    const s = toggleRiichi(start(), 2);
    expect(s.scores[2]).toBe(24000);
    expect(potOnTable(s)).toBe(1);
  });

  it('gives the whole table to the winner, including sticks laid this hand', () => {
    let s = start();
    s = toggleRiichi(s, 1);
    s = toggleRiichi(s, 2);
    s = play(s, win(1, 0, { dealIn: 3, han: 3, fu: 30 }));
    // 3900 won, minus their own 1000 stick, plus both sticks back.
    expect(s.scores[1]).toBe(25000 - 1000 + 3900 + 2000);
    expect(s.scores[2]).toBe(24000);
    expect(potOnTable(s)).toBe(0);
    expect(total(s)).toBe(100000);
  });

  it('leaves the sticks on the table through a draw and pays them out later', () => {
    let s = start();
    s = toggleRiichi(s, 0);
    s = play(s, { kind: 'exhaustiveDraw', tenpai: [0] });
    expect(potOnTable(s)).toBe(1);
    s = play(s, win(3, 0, { dealIn: 1, han: 3, fu: 30 }));
    // Seat 3 paid 1000 noten in the draw, then takes 3900 plus the carried
    // stick and the honba the draw left behind.
    expect(s.scores[3]).toBe(25000 - 1000 + 3900 + 1000 + 300);
  });

  it('records the sticks in the row so a replay of deltas reproduces the table', () => {
    let s = start();
    s = toggleRiichi(s, 1);
    const { state, row } = recordHand(s, win(1, 0, { dealIn: 3, han: 3, fu: 30 }));
    const replayed = [0, 1, 2, 3].map((i) => 25000 + row.scoreDelta[i]!);
    expect(replayed).toEqual(state.scores);
  });
});

describe('draws', () => {
  it('pays 3000 from the noten players, split on each side', () => {
    const one = play(start(), { kind: 'exhaustiveDraw', tenpai: [0] });
    expect(one.scores[0]).toBe(28000);
    expect(one.scores[1]).toBe(24000);

    const two = play(start(), { kind: 'exhaustiveDraw', tenpai: [0, 1] });
    expect(two.scores[0]).toBe(26500);
    expect(two.scores[2]).toBe(23500);

    const three = play(start(), { kind: 'exhaustiveDraw', tenpai: [0, 1, 2] });
    expect(three.scores[0]).toBe(26000);
    expect(three.scores[3]).toBe(22000);
  });

  it('pays nothing when everyone or nobody is tenpai', () => {
    expect(play(start(), { kind: 'exhaustiveDraw', tenpai: [] }).scores).toEqual(
      [25000, 25000, 25000, 25000]);
    expect(play(start(), { kind: 'exhaustiveDraw', tenpai: [0, 1, 2, 3] }).scores).toEqual(
      [25000, 25000, 25000, 25000]);
  });

  it('repeats the dealer only when the dealer was tenpai', () => {
    const kept = play(start(), { kind: 'exhaustiveDraw', tenpai: [0, 1] });
    expect(kept.round).toEqual({ wind: 'este', number: 1 });
    expect(kept.honba).toBe(1);

    const passed = play(start(), { kind: 'exhaustiveDraw', tenpai: [1, 2] });
    expect(passed.round).toEqual({ wind: 'este', number: 2 });
    expect(passed.honba).toBe(1);
  });

  it('adds a honba and repeats the dealer on an abortive draw, paying nothing', () => {
    const s = play(start(), { kind: 'abortiveDraw', reason: 'four_riichi' });
    expect(s.scores).toEqual([25000, 25000, 25000, 25000]);
    expect(s.round).toEqual({ wind: 'este', number: 1 });
    expect(s.honba).toBe(1);
  });

  it('pays a nagashi mangan as a tsumo and leaves the sticks on the table', () => {
    let s = toggleRiichi(start(), 3);
    s = play(s, { kind: 'nagashiMangan', winner: 1, tenpai: [] });
    expect(s.scores[1]).toBe(25000 + 8000);
    expect(s.scores[0]).toBe(25000 - 4000);   // dealer pays double
    expect(s.scores[2]).toBe(25000 - 2000);
    expect(potOnTable(s)).toBe(1);
  });
});

describe('ending the match', () => {
  it('ends immediately when a player goes below zero', () => {
    let s = start();
    s = adjustScore(s, 1, -24000, 'setup for the test');
    s = play(s, win(0, 0, { mode: 'ron', dealIn: 1, han: 4, fu: 40 }));
    expect(s.scores[1]).toBeLessThan(0);
    expect(s.status).toBe('finished');
    expect(s.endReason).toBe('bust');
  });

  it('ends at the end of the final round when someone has reached the target', () => {
    let s = start({ length: 'east' });
    s = adjustScore(s, 1, 10000, '');
    for (let i = 0; i < 4; i++) s = play(s, win(((i + 1) % 4) as Seat, i as Seat, { dealIn: 0 }));
    expect(s.status).toBe('finished');
    expect(s.endReason).toBe('final_round');
    // Ended in East 4: there is no South 1 to have moved on to.
    expect(s.round).toEqual({ wind: 'este', number: 4 });
  });

  it('goes to sudden death when nobody has reached the target', () => {
    let s = start({ length: 'east' });
    // Four flat draws: the dealership passes each time, nobody gets near 30000.
    for (let i = 0; i < 4; i++) s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    expect(s.status).toBe('in_progress');
    expect(s.round).toEqual({ wind: 'sur', number: 1 });
  });

  it('plays one more wind at most: an East match stops at South 4', () => {
    let s = start({ length: 'east' });
    // Flat draws with every dealer noten: nobody ever gets near the goal.
    for (let i = 0; i < 7; i++) s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    expect(s.status).toBe('in_progress');
    expect(s.round).toEqual({ wind: 'sur', number: 4 });
    s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    expect(s.status).toBe('finished');
    expect(s.endReason).toBe('final_round');
    expect(s.round).toEqual({ wind: 'sur', number: 4 });
  });

  it('ends sudden death the moment a hand puts someone over the target', () => {
    let s = start({ length: 'east' });
    for (let i = 0; i < 4; i++) s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    expect(s.status).toBe('in_progress');
    s = play(s, win(1, 0, { mode: 'ron', dealIn: 2, han: 5, fu: 30 }));
    expect(s.scores[1]).toBeGreaterThanOrEqual(30000);
    expect(s.status).toBe('finished');
  });

  /** An East match at East 4, after a win by each of East 1-3's non-dealers off seat 0. */
  const toEast4 = (lead: { seat: Seat; by: number }) => {
    let s = adjustScore(start({ length: 'east' }), lead.seat, lead.by, '');
    for (let i = 0; i < 3; i++) s = play(s, win(((i + 1) % 4) as Seat, i as Seat, { dealIn: 0 }));
    expect(s.round).toEqual({ wind: 'este', number: 4 });
    return s;
  };

  it('ends All Last on a dealer win that leaves the dealer 1st: agari-yame, as Mahjong Soul', () => {
    const s = play(toEast4({ seat: 3, by: 10000 }), win(3, 3, { dealIn: 0 }));
    expect(s.status).toBe('finished');
    expect(s.endReason).toBe('final_round');
    expect(s.round).toEqual({ wind: 'este', number: 4 });
  });

  it('repeats All Last when the dealer wins but is not 1st after it', () => {
    const s = play(toEast4({ seat: 1, by: 20000 }), win(3, 3, { dealIn: 0 }));
    expect(s.status).toBe('in_progress');
    expect(s.round).toEqual({ wind: 'este', number: 4 });
    expect(s.honba).toBe(1);
  });

  it('repeats All Last for a dealer 1st and tenpai through a draw: no tenpai-yame', () => {
    const s = play(toEast4({ seat: 3, by: 10000 }), { kind: 'exhaustiveDraw', tenpai: [3] });
    expect(s.status).toBe('in_progress');
    expect(s.round).toEqual({ wind: 'este', number: 4 });
  });

  it('plays on after a dealer win in 1st short of the goal, as any All Last would', () => {
    let s = start({ length: 'east' });
    for (let i = 0; i < 3; i++) s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    s = play(s, win(3, 3, { dealIn: 0, han: 1 }));    // 1,500 + 900 honba: 27,400
    expect(s.scores[3]).toBe(27400);
    expect(s.status).toBe('in_progress');
    expect(s.round).toEqual({ wind: 'este', number: 4 });
  });

  it('ends the extra wind’s last round on a dealer win in 1st, goal or not', () => {
    const atSouth4 = (): MatchState => ({ ...start({ length: 'east' }), round: { wind: 'sur', number: 4 } });
    const top = play(atSouth4(), win(3, 3, { dealIn: 0, han: 1 }));
    expect(top.status).toBe('finished');
    const behind = play(adjustScore(atSouth4(), 0, 2000, ''), win(3, 3, { dealIn: 1, han: 1 }));
    expect(behind.status).toBe('in_progress');
    expect(behind.round).toEqual({ wind: 'sur', number: 4 });
  });
});

describe('All Last', () => {
  const sanma: Partial<MatchConfig> = {
    players: 3, uma: [15, 0, -15], emptySide: 'top',
    seats: [{ playerId: null, name: 'A' }, { playerId: null, name: 'B' }, { playerId: null, name: 'C' }],
  };
  const at = (over: Partial<MatchConfig>, round: MatchState['round']): MatchState =>
    ({ ...start(over), round });

  it('is the final round of the match, at either length and player count', () => {
    expect(isAllLast(at({}, { wind: 'sur', number: 4 }))).toBe(true);
    expect(isAllLast(at({}, { wind: 'sur', number: 3 }))).toBe(false);
    expect(isAllLast(at({ length: 'east' }, { wind: 'este', number: 4 }))).toBe(true);
    expect(isAllLast(at(sanma, { wind: 'sur', number: 3 }))).toBe(true);
    expect(isAllLast(at(sanma, { wind: 'sur', number: 2 }))).toBe(false);
  });

  it('is never the first round of a match', () => {
    expect(isAllLast(start())).toBe(false);
    expect(isAllLast(start({ length: 'east' }))).toBe(false);
  });

  it('is every hand of sudden death, any of which can end the match', () => {
    expect(isAllLast(at({}, { wind: 'oeste', number: 1 }))).toBe(true);
    expect(isAllLast(at({ length: 'east' }, { wind: 'sur', number: 2 }))).toBe(true);
  });

  it('is not a finished match', () => {
    const s = at({}, { wind: 'sur', number: 4 });
    expect(isAllLast(endMatchManually(s))).toBe(false);
  });

  it('is reached by playing into it', () => {
    let s = start({ length: 'east' });
    for (let i = 0; i < 3; i++) s = play(s, win(((i + 1) % 4) as Seat, i as Seat, { dealIn: 0 }));
    expect(s.round).toEqual({ wind: 'este', number: 4 });
    expect(isAllLast(s)).toBe(true);
  });
});

describe('undo', () => {
  it('puts the table back exactly, including the round and the honba', () => {
    let s = play(start(), win(0, 0, { dealIn: 1 }));
    const before = structuredClone(s);
    s = play(s, win(2, 0, { dealIn: 1, han: 4, fu: 40 }));
    expect(undoLastHand(s)).toEqual(before);
  });

  it('gives the riichi sticks back to the table, still declared', () => {
    let s = start();
    s = toggleRiichi(s, 1);
    const before = structuredClone(s);
    s = play(s, win(1, 0, { dealIn: 3 }));
    const undone = undoLastHand(s);
    expect(undone.pendingRiichi).toEqual([1]);
    expect(undone.scores).toEqual(before.scores);
    expect(potOnTable(undone)).toBe(1);
  });

  it('reopens a match that a bust had finished', () => {
    let s = adjustScore(start(), 1, -24000, '');
    s = play(s, win(0, 0, { mode: 'ron', dealIn: 1, han: 4, fu: 40 }));
    expect(s.status).toBe('finished');
    expect(undoLastHand(s).status).toBe('in_progress');
  });

  it('does nothing on a match with no hands', () => {
    const s = start();
    expect(undoLastHand(s)).toEqual(s);
  });
});

describe('manual control', () => {
  it('records an adjustment row alongside the score change', () => {
    const s = adjustScore(start(), 2, -8000, 'chombo, agreed at the table');
    expect(s.scores[2]).toBe(17000);
    expect(s.adjustments).toHaveLength(1);
    expect(s.adjustments[0]).toMatchObject({ seat: 2, delta: -8000, afterSeq: 0 });
  });

  it('advances the round without recording a hand', () => {
    const s = advanceRoundManually(start());
    expect(s.round).toEqual({ wind: 'este', number: 2 });
    expect(s.hands).toHaveLength(0);
  });
});

describe('rows for the history', () => {
  it('shapes a win row the way DATA_MODEL describes', () => {
    const { row } = recordHand(start(), win(1, 0, { mode: 'ron', dealIn: 2, han: 3, fu: 30 }));
    expect(row).toMatchObject({
      seq: 1, roundWind: 'este', roundNumber: 1, honba: 0, riichiPotBefore: 0,
      outcome: 'ron', dealInSeat: 2,
    });
    expect(row.wins).toEqual([{
      winnerSeat: 1, han: 3, fu: 30, level: 'sinNombre', basePoints: 960,
      pointsWon: 3900, isManual: true, winnerOpen: false, handTiles: null,
      // A typed-in value carries no situation, which is not an empty one.
      situationFlags: null, yakus: [],
    }]);
    expect(row.scoreDelta).toEqual([0, 3900, -3900, 0]);
    expect(row.clientUuid).toBeTruthy();
  });

  it('keeps an open/closed nobody gave as unknown, not closed', () => {
    const { row } = recordHand(start(), win(1, 0, { mode: 'ron', dealIn: 2, open: null }));
    expect(row.wins[0]!.winnerOpen).toBeNull();
  });

  it('numbers hands from one, in order', () => {
    let s = start();
    for (let i = 0; i < 3; i++) s = play(s, win(1, dealerOf(s.round, 4), { dealIn: 2 }));
    expect(s.hands.map((h) => h.seq)).toEqual([1, 2, 3]);
  });

  it('tracks the best limit reached, for matches.max_level', () => {
    let s = start();
    expect(maxLevel(s)).toBeNull();
    s = play(s, win(1, 0, { dealIn: 2, han: 2, fu: 30 }));
    s = play(s, win(1, 1, { dealIn: 2, han: 7, fu: 30 }));
    s = play(s, win(1, 1, { dealIn: 2, han: 3, fu: 30 }));
    expect(maxLevel(s)).toBe('haneman');
  });
});

describe('placements', () => {
  it('orders by score and applies uma by placement', () => {
    const result = placements([31000, 25000, 24000, 20000], DEFAULT_UMA);
    expect(result.map((p) => p.seat)).toEqual([0, 1, 2, 3]);
    expect(result.map((p) => p.umaPoints)).toEqual([20, 10, -10, -20]);
  });

  it('breaks ties towards the seat closer to the starting East', () => {
    const result = placements([25000, 25000, 25000, 25000], DEFAULT_UMA);
    expect(result.map((p) => p.seat)).toEqual([0, 1, 2, 3]);
    expect(result.map((p) => p.place)).toEqual([1, 2, 3, 4]);
  });

  it('turns final scores into results that sum to zero, oka to 1st', () => {
    const cfg = { players: 4 as const, startingPoints: 25000, targetScore: 30000, uma: [30, 10, -10, -30] };
    const r = matchResults([34500, 42000, 15500, 8000] as Delta, cfg);
    // The backlog's example: 2nd on 34,500 is (34.5 - 30) + 10 = +14.5.
    expect(r[1]).toMatchObject({ seat: 0, place: 2, total: 14500 });
    expect(r[0]).toMatchObject({ seat: 1, oka: 20000, total: 12000 + 30000 + 20000 });
    expect(r.reduce((a, p) => a + p.total, 0)).toBe(0);
    expect(resultLabel(14500)).toBe('+14.5');
    expect(resultLabel(-22000)).toBe('−22.0');
  });

  it('adds +5 MP to everyone for a ranked match, so MPs do not sum to zero', () => {
    const cfg = { players: 4 as const, startingPoints: 25000, targetScore: 30000, uma: [30, 10, -10, -30] };
    const r = matchResults([34500, 42000, 15500, 8000] as Delta, cfg);
    expect(mpOf(r[1]!)).toBe(14500 + 5000);
    expect(r.reduce((a, p) => a + mpOf(p), 0)).toBe(4 * MP_BONUS);
  });

  it('has no oka when the target is the starting score', () => {
    const r = matchResults([30000, 25000, 25000, 20000] as Delta,
      { players: 4, startingPoints: 25000, targetScore: 25000, uma: [20, 10, -10, -20] });
    expect(r.map((p) => p.oka)).toEqual([0, 0, 0, 0]);
    expect(r.reduce((a, p) => a + p.total, 0)).toBe(0);
  });

  it('sums uma to zero', () => {
    const result = placements([40000, 30000, 20000, 10000], DEFAULT_UMA);
    expect(result.reduce((a, p) => a + p.umaPoints, 0)).toBe(0);
  });
});


describe('typed-in hands that cannot happen', () => {
  /** Nothing picked: a ron, no riichi, open/closed unsaid. */
  const can = (shape: Partial<ManualShape>) => manualReachable({
    mode: 'ron', riichi: false, open: null, han: null, fu: null, ...shape,
  });

  it('allows 20 fu only on a closed tsumo, from two han', () => {
    expect(can({ mode: 'tsumo', han: 1, fu: 20 })).toBe(false);   // pinfu alone is 1 han
    expect(can({ mode: 'tsumo', han: 2, fu: 20 })).toBe(true);    // pinfu + menzen tsumo
    expect(can({ mode: 'ron', han: 2, fu: 20 })).toBe(false);     // a closed ron adds 10 fu
    expect(can({ mode: 'ron', han: 4, fu: 20 })).toBe(false);
    expect(can({ mode: 'tsumo', open: true, fu: 20 })).toBe(false); // open pinfu shape is 30
  });

  it('allows 25 fu only closed, from two han on a ron and three on a tsumo', () => {
    expect(can({ han: 1, fu: 25 })).toBe(false);                  // chiitoitsu is 2 han
    expect(can({ han: 2, fu: 25 })).toBe(true);
    expect(can({ mode: 'tsumo', han: 2, fu: 25 })).toBe(false);   // + menzen tsumo
    expect(can({ mode: 'tsumo', han: 3, fu: 25 })).toBe(true);
    expect(can({ open: true, fu: 25 })).toBe(false);
  });

  it('counts a declared riichi, and the menzen tsumo that comes with it', () => {
    expect(can({ riichi: true, han: 1, fu: 30 })).toBe(true);
    expect(can({ riichi: true, mode: 'tsumo', han: 1 })).toBe(false);
    expect(can({ riichi: true, mode: 'tsumo', han: 2, fu: 30 })).toBe(true);
    expect(can({ riichi: true, mode: 'tsumo', han: 2, fu: 20 })).toBe(false); // pinfu makes 3
    expect(can({ riichi: true, mode: 'tsumo', han: 3, fu: 20 })).toBe(true);
    expect(can({ riichi: true, han: 2, fu: 25 })).toBe(false);    // chiitoitsu makes 3
    expect(can({ riichi: true, mode: 'tsumo', han: 3, fu: 25 })).toBe(false);
    expect(can({ riichi: true, mode: 'tsumo', han: 4, fu: 25 })).toBe(true);
  });

  it('never has riichi on an open hand', () => {
    expect(can({ riichi: true, open: true })).toBe(false);
    expect(can({ riichi: true, open: false })).toBe(true);
  });

  it('only guesses about what is still unpicked', () => {
    // Open/closed unsaid: 25 fu is still possible, as a closed hand.
    expect(can({ fu: 25 })).toBe(true);
    // A tsumo is still possible at one han -- open, or closed with menzen tsumo alone.
    expect(can({ mode: 'tsumo', han: 1 })).toBe(true);
    expect(can({ mode: 'tsumo', han: 1, open: true })).toBe(true);
  });

  it('leaves 30 fu and up open at every han without riichi', () => {
    for (const fu of MANUAL_FU.filter((f) => f >= 30)) {
      for (const han of MANUAL_HAN) {
        for (const open of [false, true]) {
          expect(can({ mode: 'ron', han, fu, open })).toBe(true);
          expect(can({ mode: 'tsumo', han, fu, open })).toBe(true);
        }
      }
    }
  });
});

describe('multiple ron', () => {
  it('makes the discarder pay every winner', () => {
    const s = play(start(), multiRon(2, 0, [1, 3]));
    expect(s.scores[1]).toBe(25000 + 3900);
    expect(s.scores[3]).toBe(25000 + 3900);
    expect(s.scores[2]).toBe(25000 - 7800);
    expect(total(s)).toBe(100000);
  });

  it('pays the honba once, to the winner nearest the discarder', () => {
    let s = play(start(), win(0, 0, { dealIn: 1 }));     // dealer win: honba 1
    const before = [...s.scores];
    // Seat 1 discards; seats 2 and 0 ron. Seat 2 is next in turn order.
    s = play(s, multiRon(1, 0, [2, 0]));
    expect(s.scores[2]).toBe(before[2]! + 3900 + 300);
    expect(s.scores[0]).toBe(before[0]! + 5800);          // dealer rate, no honba
    expect(s.scores[1]).toBe(before[1]! - 3900 - 5800 - 300);
    expect(total(s)).toBe(100000);
  });

  it('splits the riichi pot, giving the odd stick to the nearest winner', () => {
    let s = start();
    s = toggleRiichi(s, 0);
    s = toggleRiichi(s, 1);
    s = toggleRiichi(s, 3);                              // three sticks on the table
    // Seat 1 discards; seats 2 and 3 ron. Seat 2 is nearest in turn order.
    s = play(s, multiRon(1, 0, [2, 3]));
    expect(s.scores[2]).toBe(25000 + 3900 + 2000);       // one stick plus the odd one
    expect(s.scores[3]).toBe(25000 - 1000 + 3900 + 1000);
    expect(potOnTable(s)).toBe(0);
    expect(total(s)).toBe(100000);
  });

  it('repeats the dealer when the dealer is any of the winners', () => {
    const s = play(start(), multiRon(2, 0, [1, 0]));
    expect(s.round).toEqual({ wind: 'este', number: 1 });
    expect(s.honba).toBe(1);
  });

  it('passes the deal when the dealer is not among the winners', () => {
    const s = play(start(), multiRon(0, 0, [1, 2]));
    expect(s.round).toEqual({ wind: 'este', number: 2 });
  });

  it('records one win row per winner, each with its own value', () => {
    const { row } = recordHand(start(), multiRon(2, 0, [1, 3]));
    expect(row.wins).toHaveLength(2);
    expect(row.wins.map((w) => w.winnerSeat)).toEqual([1, 3]);
    expect(row.outcome).toBe('ron');
    expect(row.dealInSeat).toBe(2);
  });

  it('undoes cleanly', () => {
    const before = start();
    const after = play(before, multiRon(2, 0, [1, 3]));
    expect(undoLastHand(after)).toEqual(before);
  });
});

describe('what a hand is worth', () => {
  /**
   * With no riichi sticks about, a win's value is exactly what its winner
   * gained: the payment at the table's size, plus the honba they took.
   */
  const gained = (state: MatchState, input: HandInput) => {
    const { state: next, row } = recordHand(state, input);
    return row.wins.map((w) => ({
      value: handValue(w, row, state.config),
      gained: next.scores[w.winnerSeat]! - state.scores[w.winnerSeat]!,
    }));
  };
  // Dealer repeats to build honba: two dealer rons leave honba 2.
  const repeated = (over: Partial<MatchConfig> = {}) =>
    play(play(start(over), win(0, 0, { dealIn: 1 })), win(0, 0, { dealIn: 2 }));

  it('includes the honba on a ron and on a tsumo', () => {
    expect(gained(repeated(), win(1, 0, { dealIn: 2 }))).toEqual([{ value: 3900 + 600, gained: 4500 }]);
    expect(gained(repeated(), win(1, 0, { mode: 'tsumo' })))
      .toEqual([{ value: 4000 + 600, gained: 4600 }]);
  });

  it('gives the honba of a multiple ron to the nearest winner only', () => {
    expect(gained(repeated(), multiRon(1, 0, [2, 3]))).toEqual([
      { value: 3900 + 600, gained: 4500 }, { value: 3900, gained: 3900 },
    ]);
  });

  it("follows sanma's tsumo and honba, and Tiktok's", () => {
    const sanma = config({ players: 3, seats: config().seats.slice(0, 3), uma: [15, 0, -15], startingPoints: 35000 });
    const s = play(play(createMatch(sanma), win(0, 0, { dealIn: 1 })), win(0, 0, { dealIn: 2 }));
    // 1,000 / 2,000 from two payers, and 500 a payer for each of 2 honba.
    expect(gained(s, win(1, 0, { mode: 'tsumo' }))).toEqual([{ value: 3000 + 2000, gained: 5000 }]);
    expect(gained(repeated({ tiktok: true }), win(1, 0, { mode: 'tsumo' })))
      .toEqual([{ value: 4000 + 3000, gained: 7000 }]);
  });

  it("is the best hand's value too", () => {
    const s = play(repeated(), win(1, 0, { dealIn: 2, han: 5 }));
    expect(bestHand(s)?.value).toBe(8000 + 600);
  });
});

describe('correcting the whole table', () => {
  it('writes one adjustment per seat that moved', () => {
    const s = adjustScores(start(), [26000, 24000, 25000, 25000], 'miscount');
    expect(s.scores).toEqual([26000, 24000, 25000, 25000]);
    expect(s.adjustments).toHaveLength(2);
    expect(s.adjustments.map((a) => a.seat)).toEqual([0, 1]);
    expect(s.adjustments.every((a) => a.note === 'miscount')).toBe(true);
  });

  it('does nothing when nothing moved', () => {
    const s = adjustScores(start(), [25000, 25000, 25000, 25000]);
    expect(s.adjustments).toHaveLength(0);
  });
});

describe('live places', () => {
  it('has none while every score is level', () => {
    expect(placesOf([25000, 25000, 25000, 25000] as Delta)).toBeNull();
  });

  it('ranks by score, indexed by seat, breaking ties by seat as the end screen does', () => {
    expect(placesOf([24000, 30000, 24000, 22000] as Delta)).toEqual([2, 1, 3, 4]);
    expect(placesOf([35800, 34500, 34700] as Delta)).toEqual([1, 3, 2]);
  });

  it('names places as the table says them', () => {
    expect([1, 2, 3, 4].map(placeLabel)).toEqual(['1st', '2nd', '3rd', '4th']);
  });
});

describe('sticks left on the table at the end', () => {
  it('go to 1st when the last hand is a draw', () => {
    let s = start({ length: 'east' });
    s = adjustScore(s, 2, 10000, '');                 // Cami leads
    s = toggleRiichi(s, 0);                            // a stick goes down...
    for (let i = 0; i < 4; i++) s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    expect(s.status).toBe('finished');                 // ...and nobody wins it
    expect(s.potCarried).toBe(0);
    expect(s.scores[2]).toBe(35000 + 1000);
    expect(s.adjustments.at(-1)).toMatchObject({ seat: 2, delta: 1000, note: LEFTOVER_NOTE });
    // Points are neither made nor lost.
    expect(s.scores.reduce((a, b) => a + b, 0)).toBe(4 * 25000 + 10000);
  });

  it('go to 1st on a manual end too, declared-but-unplayed sticks included', () => {
    let s = adjustScore(start(), 1, 5000, '');
    s = toggleRiichi(s, 3);
    s = endMatchManually(s);
    expect(s.scores[1]).toBe(30000 + 1000);
    expect(s.scores[3]).toBe(24000);
    expect(s.pendingRiichi).toEqual([]);
    const rebuilt = fromRows(toRows(s));
    expect(rebuilt.scores).toEqual(s.scores);
  });

  it('come back off 1st when the ending hand is undone', () => {
    let s = start({ length: 'east' });
    s = adjustScore(s, 2, 10000, '');
    s = toggleRiichi(s, 0);
    for (let i = 0; i < 4; i++) s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    const undone = undoLastHand(s);
    expect(undone.status).toBe('in_progress');
    expect(undone.scores[2]).toBe(35000);
    expect(undone.potCarried).toBe(1);
    expect(undone.adjustments.some((a) => a.note === LEFTOVER_NOTE)).toBe(false);
  });
});


describe('the timeline as events', () => {
  it('puts each adjustment where it was made, one event per correction', () => {
    let s = play(start(), win(1, 0, { dealIn: 2 }));                  // hand 1
    s = adjustScores(s, [25000, 28900 - 1000, 21100 + 1000, 25000], 'lost stick');
    s = play(s, win(2, 1, { dealIn: 3 }));                              // hand 2
    s = adjustScore(s, 0, 500, 'one');
    s = adjustScore(s, 3, -500, 'two');
    const { start: deal, events } = timelineOf(s);
    expect(deal.scores).toEqual([25000, 25000, 25000, 25000]);
    expect(events.map((e) => e.kind === 'hand' ? `hand ${e.row.seq}` : `adjust ${e.afterSeq}`))
      .toEqual(['hand 1', 'adjust 1', 'hand 2', 'adjust 2', 'adjust 2']);
    const correction = events[1]!;
    expect(correction.kind === 'adjustment' && correction.adjustments).toHaveLength(2);
    expect(correction.kind === 'adjustment' && correction.delta).toEqual([0, -1000, 1000, 0]);
    // A hand's standings are its own, before the correction after it.
    expect(events[0]!.after.scores).toEqual([25000, 28900, 21100, 25000]);
    expect(events[1]!.after.scores).toEqual([25000, 27900, 22100, 25000]);
    // The last event is where the table stands.
    expect(events.at(-1)!.after.scores).toEqual(s.scores);
  });

  it('starts an entered match with its final scores', () => {
    const s = enterPlayedMatch();
    const { events } = timelineOf(s);
    expect(events.every((e) => e.kind === 'adjustment')).toBe(true);
    expect(events.at(-1)!.after.scores).toEqual(s.scores);
  });
});

describe('standings over time', () => {
  it('replays the rows to the final scores, places by seat order on a tie', () => {
    const state = playEverything();
    const over = standingsOverTime(state);
    expect(over).toHaveLength(state.hands.length + 1);
    expect(over[0]!.places).toEqual([1, 2, 3, 4]);
    expect(over[0]!.scores).toEqual([25000, 25000, 25000, 25000]);
    expect(over.at(-1)!.scores).toEqual(state.scores);
    const final = placements(state.scores, []);
    for (const p of final) expect(over.at(-1)!.places[p.seat]).toBe(p.place);
  });
});


describe('changing the length of a finished match', () => {
  it('keeps a South match ended early in East as an East match', () => {
    let s = play(start(), win(1, 0, { dealIn: 2 }));
    s = endMatchManually(s);
    expect(canSaveAsEast(s)).toBe(true);
    const east = saveAsEast(s);
    expect(east.config.length).toBe('east');
    expect({ ...east, config: s.config }).toEqual(s);
  });

  it('only when it ended early and no South hand was played', () => {
    let s = start();
    for (let i = 0; i < 4; i++) s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    expect(s.round).toEqual({ wind: 'sur', number: 1 });
    // East 4 done and South 1 dealt, but nothing played in it: still fine.
    expect(canSaveAsEast(endMatchManually(s))).toBe(true);
    s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    expect(canSaveAsEast(endMatchManually(s))).toBe(false);
    expect(canSaveAsEast(endMatchManually(start({ length: 'east' })))).toBe(false);
  });

  it('carries an East match on into South 1, sticks and honba back on the table', () => {
    let s = start({ length: 'east' });
    s = adjustScore(s, 2, 10000, '');
    s = toggleRiichi(s, 0);
    for (let i = 0; i < 4; i++) s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    expect(s.endReason).toBe('final_round');
    const on = continueAsSouth(s)!;
    expect(on.status).toBe('in_progress');
    expect(on.config.length).toBe('south');
    expect(on.round).toEqual({ wind: 'sur', number: 1 });
    expect(on.honba).toBe(4);
    expect(on.potCarried).toBe(1);
    expect(on.scores[2]).toBe(35000);
    expect(on.adjustments.some((a) => a.note === LEFTOVER_NOTE)).toBe(false);
    expect(on.endReason).toBeNull();
  });

  it('repeats the round when sudden death ended on a dealer win', () => {
    let s = start({ length: 'east' });
    for (let i = 0; i < 4; i++) s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    expect(s.round).toEqual({ wind: 'sur', number: 1 });
    s = play(s, win(0, 0, { mode: 'ron', dealIn: 2, han: 5, fu: 30 }));   // South 1's dealer
    expect(s.status).toBe('finished');
    const on = continueAsSouth(s)!;
    expect(on.round).toEqual({ wind: 'sur', number: 1 });
    expect(on.honba).toBe(5);
  });

  it('resumes a match ended early where it stood, but not one that busted', () => {
    const early = endMatchManually(play(start({ length: 'east' }), win(1, 0, { dealIn: 2 })));
    expect(continueAsSouth(early)!.round).toEqual({ wind: 'este', number: 2 });
    let bust = adjustScore(start({ length: 'east' }), 2, -20000, '');
    bust = play(bust, win(1, 0, { dealIn: 2, han: 5, fu: 30 }));
    expect(bust.endReason).toBe('bust');
    expect(continueAsSouth(bust)).toBeNull();
  });

  it('goes on into West after South 4, or not at all when South 4 ended it anyway', () => {
    // Sudden death ran to the hard stop with nobody at the goal: as a South
    // match, that is its own sudden death into West.
    let s = start({ length: 'east' });
    for (let i = 0; i < 8; i++) s = play(s, { kind: 'exhaustiveDraw', tenpai: [] });
    expect(s.round).toEqual({ wind: 'sur', number: 4 });
    expect(continueAsSouth(s)!.round).toEqual({ wind: 'oeste', number: 1 });
    // South 4 lost by its dealer, with somebody over the goal: a South match ends there too.
    let t = start({ length: 'east' });
    for (let i = 0; i < 7; i++) t = play(t, { kind: 'exhaustiveDraw', tenpai: [] });
    t = play(t, win(1, 3, { dealIn: 2, han: 5, fu: 30 }));
    expect(t.status).toBe('finished');
    expect(continueAsSouth(t)).toBeNull();
  });
});


describe('a match entered after it was played', () => {
  it('is finished, with the final scores and nothing else', () => {
    const state = enterPlayedMatch();
    expect(state.status).toBe('finished');
    expect(state.imported).toBe(true);
    expect(state.scores).toEqual([33000, 33000, 26000, 8000]);
    expect(state.hands).toEqual([]);
    // Nobody knows how long it took, so nothing will say.
    expect(state.endedAt).toBeNull();
    expect(state.startedAt).toBe('2026-10-10T21:00:00.000Z');
    expect(state.adjustments.every((a) => a.note === IMPORTED_NOTE && a.afterSeq === 0)).toBe(true);
    expect(state.adjustments.map((a) => a.seat)).toEqual([0, 1, 2, 3]);
  });

  it('places a tie by the starting winds, and pays MAKApoints like any other', () => {
    const state = enterPlayedMatch();
    const results = matchResults(state.scores, state.config);
    expect(results.map((r) => r.seat)).toEqual([0, 1, 2, 3]);
    expect(results.reduce((a, r) => a + r.total, 0)).toBe(0);
    expect(state.ranked).toBe(true);
  });

  it('round-trips through the rows', () => {
    const state = enterPlayedMatch();
    expect(fromRows(toRows(state), nameOfTest)).toEqual(state);
    expect(toRows(state).matchPlayers.map((p) => p.placement)).toEqual([1, 2, 3, 4]);
  });

  it('leaves out a seat that ended where it started', () => {
    const state = enteredMatch(fourPlayerConfig, [25000, 35000, 20000, 20000],
      { name: '', ranked: false, playedAt: new Date() });
    expect(state.adjustments.map((a) => a.seat)).toEqual([1, 2, 3]);
  });

  it('refuses scores that could not have come out of the starting points', () => {
    expect(enteredScoresProblem(fourPlayerConfig, [33000, 33000, 26000, 8000])).toBeNull();
    expect(enteredScoresProblem(fourPlayerConfig, [33000, 33000, 26000, 9000]))
      .toMatch(/add up to 101,000.*100,000 \(\+1,000\)/);
    expect(enteredScoresProblem(fourPlayerConfig, [33050, 32950, 26000, 8000])).toMatch(/hundreds/);
    expect(enteredScoresProblem(fourPlayerConfig, [33000, 33000, 34000])).toMatch(/Every player/);
    expect(enteredScoresProblem(fourPlayerConfig, [33000, NaN, 26000, 8000])).toMatch(/Every player/);
    // A bust is a score like any other.
    expect(enteredScoresProblem(fourPlayerConfig, [52000, 30000, 20000, -2000])).toBeNull();
  });
});
