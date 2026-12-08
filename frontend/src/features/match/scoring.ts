/**
 * Riichi point arithmetic: base points, payments, honba, sticks, noten penalties
 * and placement.
 *
 * Kept apart from the reducer because two very different callers need it. When a
 * hand is scored by the engine the *payment* arrives already computed
 * (`pago/1`, `pagoTsumo/2`, ...) and is used verbatim -- it is authoritative,
 * and it already handles yakuman multipliers the client does not model. When a
 * hand is typed in by hand ("3 han 50 fu", "haneman") there is no engine result,
 * so the same numbers have to be derived here.
 *
 * Both paths converge on a `Payment`, and everything downstream -- honba, the
 * riichi pot, the per-seat delta -- is computed once from that.
 *
 * Sanma uses the same payment table. A `Payment` is what each *payer* owes, so
 * it means the same thing at either table; what changes is how many payers a
 * tsumo has. With the fourth seat gone, a non-dealer tsumo collects from the
 * dealer and one non-dealer only -- 1000 is 500 + 300 = 800, not 1100. That
 * "tsumo loss" falls out of paying the seats that exist, and `paymentTotal`
 * has to be told the player count to report it.
 */
import type { Level, Payment, WinMode } from '../../scorer/types';
import type { PlayerCount, Seat } from './seats';
import { seatsOf, turnDistance } from './seats';

/** Payments round up to the nearest 100. */
export const ceil100 = (points: number): number => Math.ceil(points / 100) * 100;

/**
 * Points paid per honba stick.
 *
 * Four players: 300 on a ron, 100 from each payer on a tsumo. This group plays
 * sanma honba at 1000 -- 1000 on a ron, 500 from each of the two payers on a
 * tsumo -- so the counter is worth chasing with one player fewer to pay it.
 */
export interface HonbaRates { ron: number; tsumoEach: number }

export const HONBA: Readonly<Record<PlayerCount, HonbaRates>> = {
  4: { ron: 300, tsumoEach: 100 },
  3: { ron: 1000, tsumoEach: 500 },
};

/**
 * The rates a match pays honba at. Tiktok Mahjong plays sanma's at either
 * table: 1000 on a ron, 500 from each payer on a tsumo -- so a four-player
 * tsumo collects 1500 a counter.
 */
export const honbaRatesOf = (config: { players: PlayerCount; tiktok?: boolean }): HonbaRates =>
  (config.tiktok ? HONBA[3] : HONBA[config.players]);

/**
 * What the honba on the table add to one win, for the score screen: on a ron
 * the discarder's whole extra, on a tsumo what each payer adds.
 */
export function honbaExtra(rates: HonbaRates, mode: 'ron' | 'tsumo', honba: number): number {
  return mode === 'ron' ? rates.ron * honba : rates.tsumoEach * honba;
}

/**
 * Everything the honba add to a win that takes them: on a ron the discarder's
 * whole extra, on a tsumo every payer's (so sanma's two payers, not three).
 */
export function honbaWon(rates: HonbaRates, mode: 'ron' | 'tsumo', honba: number,
                         players: PlayerCount): number {
  return mode === 'ron' ? rates.ron * honba : rates.tsumoEach * honba * (players - 1);
}

/**
 * Which winner takes the honba: the only one, or of several on one discard
 * the nearest to the discarder in turn order (as `ronDelta` pays them).
 */
export function honbaTaker(winners: readonly Seat[], dealIn: Seat | null,
                           players: PlayerCount): Seat | null {
  if (winners.length === 0) return null;
  if (dealIn === null) return winners[0]!;
  return [...winners].sort((a, b) =>
    turnDistance(dealIn, a, players) - turnDistance(dealIn, b, players))[0]!;
}

/** A riichi declaration costs 1000, which becomes a stick on the table. */
export const RIICHI_STICK = 1000;

/**
 * Total paid out at an exhaustive draw, split between tenpai and noten players.
 * The same 3000 at either table; in sanma it is simply split three ways.
 */
export const NOTEN_PENALTY_TOTAL = 3000;

/**
 * Base points before the dealer/ron multiplier.
 *
 * The limits are checked by han before the fu formula, because the formula
 * overflows well past mangan at high han and the named limits are flat.
 *
 * No kiriage mangan: 4 han 30 fu is 1920 base (7700 ron), not a mangan. That is
 * a house rule and this group does not use it.
 */
export function basePoints(han: number, fu: number): number {
  if (han >= 13) return 8000;   // kazoe yakuman
  if (han >= 11) return 6000;   // sanbaiman
  if (han >= 8) return 4000;    // baiman
  if (han >= 6) return 3000;    // haneman
  if (han >= 5) return 2000;    // mangan
  return Math.min(fu * 2 ** (2 + han), 2000);
}

/** Base points for a hand entered as a limit name rather than han and fu. */
export const LIMIT_BASE: Readonly<Record<string, number>> = {
  mangan: 2000,
  haneman: 3000,
  baiman: 4000,
  sanbaiman: 6000,
  kazoeYakuman: 8000,
  yakuman: 8000,
  dobleYakuman: 16000,
  tripleYakuman: 24000,
};

/** The level a han/fu pair lands in, spelled as the engine spells it. */
export function levelFor(han: number, fu: number): Level {
  if (han >= 13) return 'kazoeYakuman';
  if (han >= 11) return 'sanbaiman';
  if (han >= 8) return 'baiman';
  if (han >= 6) return 'haneman';
  if (han >= 5) return 'mangan';
  return fu * 2 ** (2 + han) >= 2000 ? 'mangan' : 'sinNombre';
}

/**
 * What the winner collects, before honba and sticks.
 *
 * Only used for manually entered hands; an engine-scored hand brings its own.
 */
export function paymentFor(base: number, isDealer: boolean, mode: WinMode): Payment {
  if (mode === 'ron') {
    return { kind: 'ron', total: ceil100(base * (isDealer ? 6 : 4)) };
  }
  if (isDealer) {
    return { kind: 'tsumoDealer', each: ceil100(base * 2) };
  }
  return { kind: 'tsumo', nonDealer: ceil100(base), dealer: ceil100(base * 2) };
}

/**
 * Base points behind a scored result.
 *
 * The engine returns a payment, not a base, so this recovers it. Going through
 * the level first matters for the yakuman variants: `dobleYakuman` is 26 han,
 * and the han formula would flatten it back to a single yakuman's 8000.
 */
export function baseFromResult(level: Level, han: number, fu: number): number {
  return LIMIT_BASE[level] ?? yakumanTailBase(level) ?? basePoints(han, fu);
}

/** '4xYakuman', '5xYakuman', ...: the engine's open tail, 8000 per yakuman. */
function yakumanTailBase(level: Level): number | null {
  const m = /^(\d+)xYakuman$/.exec(level);
  return m ? Number(m[1]) * 8000 : null;
}

/**
 * The headline number: everything the winner takes from the table, sticks
 * aside. A tsumo counts one payment per opponent, so sanma comes out smaller.
 */
export function paymentTotal(payment: Payment, players: PlayerCount): number {
  switch (payment.kind) {
    case 'ron': return payment.total;
    case 'tsumoDealer': return payment.each * (players - 1);
    case 'tsumo': return payment.nonDealer * (players - 2) + payment.dealer;
  }
}

/** The han the win menu offers directly; five and up are limits. */
export const MANUAL_HAN = [1, 2, 3, 4] as const;
/** The fu the rules can produce. 25 is chiitoitsu; 20 is a pinfu tsumo. */
export const MANUAL_FU = [20, 25, 30, 40, 50, 60, 70, 80, 90, 100, 110] as const;

/**
 * What the win menu knows about a typed-in hand. `riichi` comes from the
 * table and is never a choice; everything else is null until picked (and
 * `han`/`fu` stay null when a limit is picked instead).
 */
export interface ManualShape {
  mode: WinMode;
  riichi: boolean;
  open: boolean | null;
  han: number | null;
  fu: number | null;
}

/**
 * Whether a fully specified hand can exist. Everything here follows from four
 * facts:
 *
 * - **Riichi needs a closed hand**, and is a han of its own.
 * - **A closed tsumo is menzen tsumo**, another han. So riichi plus tsumo is
 *   at least two han, which is the first thing that rules out 1 han.
 * - **20 fu is pinfu on a tsumo**, and nothing else: pinfu needs a closed hand,
 *   and waives the tsumo's 2 fu (`puntuacion.pl`: "Pinfu por tsumo vale 20 fu
 *   fijo"). A closed ron adds 10 fu, and an open all-runs hand is rounded up
 *   to 30. So a pinfu tsumo is pinfu plus menzen tsumo: two han, three with
 *   riichi.
 * - **25 fu is chiitoitsu**, closed by nature and two han by itself, plus
 *   menzen tsumo and riichi on top when they apply.
 *
 * 30 fu and up constrain nothing: every hand can reach 30, and the high end
 * is reachable at one han (a riichi ron with two terminal ankan is already
 * 100).
 */
function shapePossible(mode: WinMode, riichi: boolean, open: boolean, han: number,
                       fu: number): boolean {
  if (riichi && open) return false;
  // Han the hand already has for being won this way, before any yaku of its shape.
  const floor = (riichi ? 1 : 0) + (!open && mode === 'tsumo' ? 1 : 0);
  let min = Math.max(1, floor);
  if (fu === 20) {
    if (open || mode === 'ron') return false;
    min = floor + 1;              // + pinfu
  } else if (fu === 25) {
    if (open) return false;
    min = floor + 2;              // + chiitoitsu
  }
  return han >= min;
}

/**
 * Whether what is picked so far can still be completed into a real hand --
 * the test for disabling a button: try the shape with that button's value, and
 * disable it if no choice of the fields still open would make the hand real.
 * Checking every button this way blocks an impossible hand from whichever
 * side it is approached: picking 25 fu rules out Open, and picking Open rules
 * out 25 fu.
 */
export function manualReachable(shape: ManualShape): boolean {
  const opens = shape.open !== null ? [shape.open] : [false, true];
  const hans = shape.han !== null ? [shape.han] : MANUAL_HAN;
  const fus = shape.fu !== null ? [shape.fu] : MANUAL_FU;
  return opens.some((open) => hans.some((han) => fus.some(
    (fu) => shapePossible(shape.mode, shape.riichi, open, han, fu))));
}

/**
 * One number per seat in play: four entries, or three in sanma.
 *
 * Typed as indexable by any `Seat` so that `delta[seat]` reads as a number, but
 * only the seats of the match are ever present -- iterate with `seatsOf`, never
 * over all four.
 */
export type Delta = number[] & Record<Seat, number>;

export const zeroDelta = (players: PlayerCount): Delta =>
  Array<number>(players).fill(0) as Delta;

/** A per-seat array built from a function of the seat. */
export const deltaOf = (players: PlayerCount, f: (seat: Seat) => number): Delta =>
  seatsOf(players).map(f) as Delta;

/** One winner of a hand, with the payment their hand earns. */
export interface WinPayment {
  winner: Seat;
  payment: Payment;
}

/**
 * The riichi sticks a hand puts down are part of that hand's delta, not of some
 * earlier state change, so that replaying the deltas from the starting score
 * reproduces the table exactly. `potBefore` counts them too -- the winner
 * collects the whole table, including sticks laid moments earlier.
 */
function payRiichi(delta: Delta, riichiSeats: readonly Seat[]): void {
  for (const seat of riichiSeats) delta[seat] -= RIICHI_STICK;
}

/**
 * Per-seat point change for a tsumo. Only the seats in play pay, which is all
 * the tsumo loss in sanma amounts to.
 */
export function tsumoDelta(args: {
  players: PlayerCount;
  winner: Seat;
  dealer: Seat;
  payment: Payment;
  honba: number;
  potBefore: number;
  riichiSeats: readonly Seat[];
  /** Defaults to the player count's own (`honbaRatesOf`). */
  rates?: HonbaRates;
}): Delta {
  const { players, winner, dealer, payment, honba, potBefore, riichiSeats } = args;
  if (payment.kind === 'ron') throw new Error('a tsumo cannot carry a ron payment');
  const delta = zeroDelta(players);
  const honbaEach = (args.rates ?? HONBA[players]).tsumoEach * honba;

  for (const seat of seatsOf(players)) {
    if (seat === winner) continue;
    const owed = payment.kind === 'tsumoDealer'
      ? payment.each
      : (seat === dealer ? payment.dealer : payment.nonDealer);
    delta[seat] -= owed + honbaEach;
    delta[winner] += owed + honbaEach;
  }

  delta[winner] += potBefore * RIICHI_STICK;
  payRiichi(delta, riichiSeats);
  return delta;
}

/**
 * Per-seat point change for a ron -- possibly several at once.
 *
 * This ruleset allows multiple ron rather than treating them as an abortive
 * draw, so the discarder pays every winner. Two things then have to be settled
 * between winners, and both go by turn order from the discarder:
 *
 * - The **honba** is paid once, to the nearest winner.
 * - The **riichi pot** is split evenly, and a stick that will not divide goes
 *   to the nearest winner as well.
 */
export function ronDelta(args: {
  players: PlayerCount;
  dealIn: Seat;
  wins: readonly WinPayment[];
  honba: number;
  potBefore: number;
  riichiSeats: readonly Seat[];
  rates?: HonbaRates;
}): Delta {
  const { players, dealIn, wins, honba, potBefore, riichiSeats } = args;
  if (wins.length === 0) throw new Error('a ron needs at least one winner');
  const delta = zeroDelta(players);

  for (const win of wins) {
    if (win.payment.kind !== 'ron') throw new Error('a ron needs a ron payment');
    delta[win.winner] += win.payment.total;
    delta[dealIn] -= win.payment.total;
  }

  const [nearest] = [...wins].sort(
    (a, b) => turnDistance(dealIn, a.winner, players) - turnDistance(dealIn, b.winner, players),
  );
  const honbaPaid = (args.rates ?? HONBA[players]).ron * honba;
  delta[nearest!.winner] += honbaPaid;
  delta[dealIn] -= honbaPaid;

  const each = Math.floor(potBefore / wins.length);
  for (const win of wins) delta[win.winner] += each * RIICHI_STICK;
  delta[nearest!.winner] += (potBefore % wins.length) * RIICHI_STICK;

  payRiichi(delta, riichiSeats);
  return delta;
}

/**
 * Per-seat point change at an exhaustive draw.
 *
 * 3000 moves from the noten players to the tenpai ones, split evenly on each
 * side. Nobody pays when everyone or no-one is tenpai. Riichi sticks stay on the
 * table, so they are not collected here -- but the ones declared this hand are
 * still part of this hand's delta.
 *
 * In sanma the same 3000 splits three ways: one tenpai takes 3000 at 1500 from
 * each of the others, two tenpai take 1500 each from the one who is not.
 */
export function drawDelta(
  players: PlayerCount, tenpai: readonly Seat[], riichiSeats: readonly Seat[],
): Delta {
  const delta = zeroDelta(players);
  const count = tenpai.length;
  if (count > 0 && count < players) {
    const gain = NOTEN_PENALTY_TOTAL / count;
    const loss = NOTEN_PENALTY_TOTAL / (players - count);
    for (const seat of seatsOf(players)) {
      delta[seat] += tenpai.includes(seat) ? gain : -loss;
    }
  }
  payRiichi(delta, riichiSeats);
  return delta;
}

/**
 * Per-seat change for a nagashi mangan: the player whose discards were all
 * terminals and honours collects a mangan, paid as a tsumo.
 *
 * It is still a draw, so the riichi sticks stay on the table rather than being
 * collected. Honba is paid, on the reading that it pays *as* a mangan tsumo.
 */
export function nagashiDelta(args: {
  players: PlayerCount;
  winner: Seat;
  dealer: Seat;
  honba: number;
  riichiSeats: readonly Seat[];
  rates?: HonbaRates;
}): Delta {
  const { players, winner, dealer, honba, riichiSeats } = args;
  return tsumoDelta({
    rates: args.rates,
    players,
    winner,
    dealer,
    payment: paymentFor(LIMIT_BASE.mangan!, winner === dealer, 'tsumo'),
    honba,
    potBefore: 0,
    riichiSeats,
  });
}

export interface Placement {
  seat: Seat;
  /** 1st through 4th, or 3rd in sanma. */
  place: 1 | 2 | 3 | 4;
  score: number;
  umaPoints: number;
}

/**
 * Final standings.
 *
 * Ties are broken by seat order, so the player who started closer to East takes
 * the higher place -- the usual convention, and it keeps placement total.
 */
export function placements(scores: Delta, uma: readonly number[]): Placement[] {
  const seats = seatsOf(scores.length as PlayerCount);
  const ordered = [...seats].sort((a, b) => scores[b] - scores[a] || a - b);
  return ordered.map((seat, index) => ({
    seat,
    place: (index + 1) as 1 | 2 | 3 | 4,
    score: scores[seat],
    umaPoints: uma[index] ?? 0,
  }));
}

/**
 * The oka: what the table pays for starting below the target. Every player
 * starts `target - starting` short, so that much times the player count is
 * missing from the totals; 1st collects it, and the results sum to zero.
 */
export const okaOf = (config: { players: PlayerCount; startingPoints: number; targetScore: number }): number =>
  (config.targetScore - config.startingPoints) * config.players;

/** One player's result: how the final score turns into a number that sums to zero. */
export interface MatchResult extends Placement {
  /** `score - target`: above or below what everyone was meant to finish on. */
  vsTarget: number;
  /** The uma in points (the config's uma is in thousands). */
  uma: number;
  /** The oka, to 1st only. */
  oka: number;
  /** vsTarget + uma + oka, in points. Across the table these sum to zero. */
  total: number;
}

/**
 * Final standings with each player's result, the standard way:
 * (final score - target score) + uma, and 1st adds the oka. Points are
 * conserved at the table and the uma sums to zero, so the results do too.
 */
export function matchResults(scores: Delta, config: {
  players: PlayerCount; startingPoints: number; targetScore: number; uma: readonly number[];
}): MatchResult[] {
  const oka = okaOf(config);
  return placements(scores, config.uma).map((p) => {
    const vsTarget = p.score - config.targetScore;
    const uma = p.umaPoints * 1000;
    const bonus = p.place === 1 ? oka : 0;
    return { ...p, vsTarget, uma, oka: bonus, total: vsTarget + uma + bonus };
  });
}

/**
 * What every player gains for having played a ranked match, on top of their
 * result: +5 MP each. It deliberately breaks the zero sum, so a regular's
 * total reflects the matches they turned up for as well as how they did.
 * The server adds the same (`store._mp_result`).
 */
export const MP_BONUS = 5000;

/** A ranked match's MAKApoints for one player: the result plus the bonus. */
export const mpOf = (result: MatchResult): number => result.total + MP_BONUS;

/** A result in thousands, signed, as tables write it: "+14.5", "-3.0". */
export const resultLabel = (points: number): string =>
  `${points > 0 ? '+' : points < 0 ? '−' : ''}${(Math.abs(points) / 1000).toFixed(1)}`;

/** The same, as MAKApoints: "+14.5 MP". A number of MP always says so. */
export const mpLabel = (points: number): string => `${resultLabel(points)} MP`;

/** "1st", "2nd", ... -- a place as the table says it. */
export const placeLabel = (place: number): string =>
  `${place}${['st', 'nd', 'rd'][place - 1] ?? 'th'}`;

/**
 * Each seat's place right now, indexed by seat.
 *
 * The same ordering as the final standings, ties included, so the place a box
 * shows at the last hand is the place the end screen gives. Null while every
 * score is level: at the start of a match the seat-order tiebreak would rank
 * four identical scores 1st to 4th, which reads as information and is not.
 */
export function placesOf(scores: Delta): number[] | null {
  if (scores.every((score) => score === scores[0])) return null;
  const places: number[] = [];
  for (const p of placements(scores, [])) places[p.seat] = p.place;
  return places;
}
