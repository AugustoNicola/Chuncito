/**
 * Match state and the `recordHand` reducer.
 *
 * React-free, for the same reason `handState.ts` is: the awkward parts here are
 * the rules, not the rendering -- dealer repeats, honba, sticks carrying across
 * a draw, sudden death, busting -- and they are worth testing directly.
 *
 * Two design points that outlive Phase 2:
 *
 * Every recorded hand is a row of exactly the shape `DATA_MODEL.md` gives
 * `hands`, with its own `scoreDelta`. Running scores are a prefix sum of those
 * deltas, so nothing recomputes from scratch and Phase 3 is wiring rather than
 * redesign.
 *
 * A hand row carries the round state it was *played under* (`roundWind`,
 * `roundNumber`, `honba`, `riichiPotBefore`, `riichiSeats`). That is what makes
 * undo exact: dropping the last row restores the table from the row itself,
 * with no compensating event and no replay.
 */
import type {
  Flag, Level, Payment, Rule, SituationWind, WinMode, YakuHan,
} from '../../scorer/types';
import type { Seat, MatchLength, PlayerCount, Round, TableSide } from './seats';
import {
  dealerOf, finalRound, isExtensionEnd, isSuddenDeath, nextRound, seatsOf, windIndex,
} from './seats';
import {
  LIMIT_BASE, RIICHI_STICK, type Delta, type WinPayment, baseFromResult, deltaOf, drawDelta,
  honbaRatesOf, honbaTaker, honbaWon, placements,
  nagashiDelta, paymentFor, paymentTotal, ronDelta, tsumoDelta, zeroDelta,
} from './scoring';
import { type Rng, type YakuWall, drawWall, hideLast, revealNext, revealedOf } from './yakuWall';

export type Outcome =
  | 'tsumo' | 'ron' | 'exhaustive_draw' | 'abortive_draw' | 'nagashi_mangan';

/** Why an abortive draw was called. Recorded for the timeline; no rule depends on it. */
export type AbortiveReason =
  | 'nine_terminals' | 'four_riichi' | 'four_kans' | 'triple_ron' | 'other';

export interface SeatPlayer {
  /** A registered player, or null for a one-off guest. */
  playerId: string | null;
  /** Display name either way; `guest_name` in the row when `playerId` is null. */
  name: string;
}

export interface MatchConfig {
  /**
   * Four players, or three for sanma. Everything rule-shaped follows from it:
   * rounds per wind, tsumo loss, honba value, the noten split, and in the hand
   * scorer the missing manzu and the nukidora.
   */
  players: PlayerCount;
  /**
   * Whether the set has one red five per suit. Off, all four fives are plain
   * and the hand scorer has no Red Five modifier; nothing else changes, since
   * aka dora only ever arrive as tiles.
   */
  redFives: boolean;
  /**
   * House rules the hand scorer applies, as the engine's own rule atoms, passed
   * to it as they are. In `ALL_RULES` order, so the rows compare exactly.
   */
  rules: readonly Rule[];
  length: MatchLength;
  startingPoints: number;
  /**
   * What every player is measured against at the end: a result is
   * `final - target + uma`, and 1st also takes the oka, the difference between
   * this and the starting points for every player (`matchResults`). Not the
   * end condition -- that is `goalScore`.
   */
  targetScore: number;
  /**
   * The score somebody must reach for the match to end at its final round;
   * short of it, play goes on for one more wind (see `endCheck`). Only the
   * end condition -- not the score placements are measured against.
   */
  goalScore: number;
  /** By placement, 1st to last; one entry per player. */
  uma: readonly number[];
  /** Indexed by seat; one entry per player. */
  seats: readonly SeatPlayer[];
  /**
   * The side of the table nobody sits at, in sanma: chosen at setup so the
   * screen matches the real table (`sidesOf`). Null with four players.
   */
  emptySide: TableSide | null;
  /**
   * Tiktok Mahjong, the group's own variant: a wall of yaku beside the dora
   * indicators, each revealed one worth 2 han to a hand that has it
   * (`yakuWall.ts`), and sanma's honba at either table (`honbaRatesOf`).
   * Chosen at setup. A third kind of match beside casual and ranked: never
   * played for MAKApoints, and left out of every player's stats.
   */
  tiktok: boolean;
}

/**
 * One winner's hand -- a `hand_wins` row.
 *
 * A hand has a *list* of these rather than a winner column, because this
 * ruleset allows multiple ron: everyone but the discarder can win the same discard,
 * each with their own hand, and each is scored separately.
 */
export interface WinRow {
  winnerSeat: Seat;
  han: number | null;
  fu: number | null;
  level: Level | null;
  /** Before the dealer/ron multiplier; compares hands across matches. */
  basePoints: number | null;
  /**
   * What this winner collected for the hand, honba and sticks aside. Shown
   * through `handValue`, which adds the honba, as the score screen does.
   */
  pointsWon: number | null;
  /** True when han/fu were typed in rather than scored from tiles. */
  isManual: boolean;
  winnerOpen: boolean | null;
  handTiles: string | null;
  /**
   * The situation flags the hand was scored under -- ippatsu, haitei, rinshan
   * and the rest. Null for a typed-in value, which has no situation to record.
   *
   * Stored because `hand_tiles` on its own is not enough to re-score a hand:
   * the tiles do not say whether the win was on the last discard or off a kan
   * replacement, and the yaku list would come back short without them.
   */
  situationFlags: Flag[] | null;
  yakus: YakuHan[];
}

/** One recorded hand: a prospective `hands` row plus its child rows. */
export interface HandRow {
  clientUuid: string;
  seq: number;
  roundWind: SituationWind;
  roundNumber: number;
  honba: number;
  /** Sticks on the table when the hand resolved, including this hand's own. */
  riichiPotBefore: number;
  outcome: Outcome;
  dealInSeat: Seat | null;
  /** Empty on a draw; one entry per winner otherwise. */
  wins: WinRow[];
  scoreDelta: Delta;
  riichiSeats: Seat[];
  /** Exhaustive draws and nagashi only. */
  tenpaiSeats: Seat[];
  abortiveReason: AbortiveReason | null;
  /**
   * When the hand was recorded, which is when it ended. A hand lasted from the
   * one before it (or the match's start) to this (`handDurations`). Null on
   * hands recorded before this was kept.
   */
  recordedAt: string | null;
  /**
   * In a Tiktok match, the yaku that were face up when the hand ended, and
   * the ura yaku under them (always as many). Empty in any other match. The
   * face-down rest of the wall is never recorded.
   */
  yakuDora: string[];
  yakuUra: string[];
}

export interface Adjustment {
  clientUuid: string;
  afterSeq: number;
  seat: Seat;
  delta: number;
  note: string;
}

export type EndReason = 'final_round' | 'bust' | 'manual';

export interface MatchState {
  /**
   * Made on the phone when the match starts, so it can be saved before the
   * server has ever heard of it; the server stores it as given.
   */
  id: string;
  config: MatchConfig;
  round: Round;
  honba: number;
  /** Sticks carried from earlier hands; this hand's declarations are separate. */
  potCarried: number;
  /** Riichi declared during the hand in progress, not yet part of any row. */
  pendingRiichi: Seat[];
  /**
   * The yaku wall of the hand in progress, in a Tiktok match that is still
   * being played; null otherwise. Like `pendingRiichi` it belongs to no row
   * yet, so the server never holds it: a match carried on from the server
   * draws a fresh one.
   */
  yakuWall: YakuWall | null;
  scores: Delta;
  hands: HandRow[];
  adjustments: Adjustment[];
  status: 'in_progress' | 'finished';
  endReason: EndReason | null;
  /**
   * Played for MAKApoints. Chosen when the match is saved, on the end screen,
   * not at setup: whether a night counted is decided once it is over.
   */
  ranked: boolean;
  /** Set on the end screen. */
  name: string;
  /** When it was played; for an entered match, when it was said to be. */
  startedAt: string;
  /** Null until it ends, and on an entered match, whose length nobody knows. */
  endedAt: string | null;
  /**
   * Played somewhere else and entered afterwards (`enteredMatch`): its final
   * scores and nothing else -- no hands, no rounds, no time taken.
   */
  imported: boolean;
}

/** The value of a win, however it was arrived at. */
export type HandValue =
  | {
      source: 'scored';
      payment: Payment;
      han: number;
      fu: number;
      level: Level;
      yakus: YakuHan[];
      handTiles: string;
      /** From `toFlags()`; the other half of what re-scoring needs. */
      flags: Flag[];
      open: boolean;
    }
  | {
      source: 'manual';
      payment: Payment;
      /** Null when a limit was picked directly rather than counted. */
      han: number | null;
      fu: number | null;
      level: Level;
      basePoints: number;
      /**
       * Optional in the win menu: null when nobody said. Stored as such, and
       * counted as "not recorded" in a player's win methods rather than guessed.
       */
      open: boolean | null;
    };

export interface WinEntry {
  winner: Seat;
  value: HandValue;
}

export type HandInput =
  /** `wins` holds one entry on a tsumo, and one to three on a ron (two in sanma). */
  | { kind: 'win'; mode: WinMode; dealIn: Seat | null; wins: WinEntry[] }
  | { kind: 'exhaustiveDraw'; tenpai: Seat[] }
  | { kind: 'abortiveDraw'; reason: AbortiveReason }
  | { kind: 'nagashiMangan'; winner: Seat; tenpai: Seat[] };

/** The seats that won a hand, whatever kind of win it was. */
export function winnersOf(input: HandInput): Seat[] {
  if (input.kind === 'win') return input.wins.map((w) => w.winner);
  if (input.kind === 'nagashiMangan') return [input.winner];
  return [];
}

/**
 * A version-4 UUID. `randomUUID` exists only in a secure context, and the phone
 * reaches the dev server over plain HTTP on the LAN, so there is a fallback that
 * builds the same thing from `getRandomValues`, which is available everywhere.
 * (Matches recorded before this carry `id-...` strings; the server takes those
 * too, since it stores ids as text.)
 */
export function uuid(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  if (typeof c?.getRandomValues === 'function') c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Setup defaults, per player count. Every one of them is editable at setup. */
export const DEFAULTS: Readonly<Record<PlayerCount, {
  uma: readonly number[]; startingPoints: number; targetScore: number; goalScore: number;
}>> = {
  4: { uma: [20, 10, -10, -20], startingPoints: 25000, targetScore: 30000, goalScore: 30000 },
  3: { uma: [15, 0, -15], startingPoints: 35000, targetScore: 40000, goalScore: 40000 },
};

export const DEFAULT_UMA: readonly number[] = DEFAULTS[4].uma;

/** The seats of this match, in turn order. */
export const seatsIn = (state: { config: MatchConfig }): readonly Seat[] =>
  seatsOf(state.config.players);

/** A fresh wall for the next hand, if the match plays with one. */
const wallFor = (config: MatchConfig, rng: Rng): YakuWall | null =>
  (config.tiktok ? drawWall(rng, undefined, config.players === 3) : null);

export function createMatch(config: MatchConfig, now = new Date(), id = uuid(),
                            rng: Rng = Math.random): MatchState {
  if (config.seats.length !== config.players || config.uma.length !== config.players) {
    throw new Error(`a ${config.players}-player match needs ${config.players} seats and uma`);
  }
  return {
    id,
    config,
    round: { wind: 'este', number: 1 },
    honba: 0,
    potCarried: 0,
    pendingRiichi: [],
    yakuWall: wallFor(config, rng),
    scores: deltaOf(config.players, () => config.startingPoints),
    hands: [],
    adjustments: [],
    status: 'in_progress',
    endReason: null,
    ranked: false,
    name: '',
    startedAt: now.toISOString(),
    endedAt: null,
    imported: false,
  };
}

// --- riichi declarations, live during a hand ---

/**
 * Toggling a riichi moves the 1000 immediately, because that is what happens at
 * the table -- the stick is out there and the player's score has dropped before
 * anyone knows how the hand ends.
 */
export function toggleRiichi(state: MatchState, seat: Seat): MatchState {
  if (state.status !== 'in_progress') return state;
  const on = state.pendingRiichi.includes(seat);
  const scores = [...state.scores] as Delta;
  scores[seat] += on ? RIICHI_STICK : -RIICHI_STICK;
  return {
    ...state,
    pendingRiichi: on
      ? state.pendingRiichi.filter((s) => s !== seat)
      : [...state.pendingRiichi, seat].sort(),
    scores,
  };
}

// --- the yaku wall, live during a hand ---

/**
 * A kan flips the next yaku, as it flips the next dora indicator. Live, like
 * a riichi: it has happened at the table before anyone knows how the hand ends.
 */
export function revealYaku(state: MatchState): MatchState {
  if (state.status !== 'in_progress' || !state.yakuWall) return state;
  return { ...state, yakuWall: revealNext(state.yakuWall) };
}

/** Puts back a yaku revealed by mistake. */
export function hideYaku(state: MatchState): MatchState {
  if (state.status !== 'in_progress' || !state.yakuWall) return state;
  return { ...state, yakuWall: hideLast(state.yakuWall) };
}

// --- recording a hand ---

const applyDelta = (scores: Delta, delta: Delta): Delta =>
  scores.map((score, s) => score + delta[s as Seat]) as Delta;

/**
 * The riichi part of a hand's delta is applied the moment it is declared, so it
 * must not be applied a second time when the hand is recorded. The row still
 * carries the full delta, including the sticks, so a replay from the starting
 * score is correct.
 */
const alreadyPaid = (players: PlayerCount, riichiSeats: readonly Seat[]): Delta => {
  const paid = zeroDelta(players);
  for (const seat of riichiSeats) paid[seat] -= RIICHI_STICK;
  return paid;
};

/**
 * True when the dealer keeps the dealership after this hand.
 *
 * On a multiple ron the dealer repeats if they are among the winners at all --
 * it is their own win that keeps the deal, not whether they were first.
 */
function dealerRepeats(input: HandInput, dealer: Seat): boolean {
  switch (input.kind) {
    case 'win': return input.wins.some((w) => w.winner === dealer);
    case 'abortiveDraw': return true;
    // A draw repeats the dealer only if the dealer was tenpai.
    case 'exhaustiveDraw': return input.tenpai.includes(dealer);
    case 'nagashiMangan': return input.tenpai.includes(dealer);
  }
}

/**
 * Honba resets only when the dealership passes after a win. A draw of any kind
 * adds a counter whether or not the dealer keeps the deal.
 */
function nextHonba(input: HandInput, honba: number, repeats: boolean): number {
  if (input.kind === 'win') return repeats ? honba + 1 : 0;
  return honba + 1;
}

const outcomeOf = (input: HandInput, mode?: WinMode): Outcome => {
  switch (input.kind) {
    case 'win': return mode === 'tsumo' ? 'tsumo' : 'ron';
    case 'exhaustiveDraw': return 'exhaustive_draw';
    case 'abortiveDraw': return 'abortive_draw';
    case 'nagashiMangan': return 'nagashi_mangan';
  }
};

/** A nagashi pays as a mangan tsumo; the row and the delta must agree on it. */
const nagashiPayment = (winner: Seat, dealer: Seat): Payment =>
  paymentFor(LIMIT_BASE.mangan!, winner === dealer, 'tsumo');

function deltaFor(input: HandInput, state: MatchState, dealer: Seat, potBefore: number): Delta {
  const riichiSeats = state.pendingRiichi;
  const players = state.config.players;
  const rates = honbaRatesOf(state.config);
  switch (input.kind) {
    case 'win': {
      const first = input.wins[0];
      if (!first) throw new Error('a win needs a winner');
      if (input.mode === 'tsumo') {
        return tsumoDelta({
          players,
          winner: first.winner,
          dealer,
          payment: first.value.payment,
          honba: state.honba,
          potBefore,
          riichiSeats,
          rates,
        });
      }
      if (input.dealIn === null) throw new Error('a ron needs a deal-in seat');
      const wins: WinPayment[] = input.wins.map((w) => ({
        winner: w.winner, payment: w.value.payment,
      }));
      return ronDelta({
        players, dealIn: input.dealIn, wins, honba: state.honba, potBefore, riichiSeats, rates,
      });
    }
    case 'exhaustiveDraw':
      return drawDelta(players, input.tenpai, riichiSeats);
    case 'abortiveDraw':
      return drawDelta(players, [], riichiSeats);
    case 'nagashiMangan':
      return nagashiDelta({
        players, winner: input.winner, dealer, honba: state.honba, riichiSeats, rates,
      });
  }
}

/**
 * Whether the match is over, and why.
 *
 * Busting is checked first: it ends the match immediately whatever the round.
 * Otherwise the match runs to the end of its final round, and then -- if nobody
 * has reached the goal score -- on into one more wind, as sudden death: it ends
 * the moment a hand puts somebody at the goal, or when that wind runs out
 * (South 4 for an East match, West 4 for a South one; round 3 in sanma).
 *
 * A dealer who wins All Last and comes out of it 1st ends the match there
 * rather than repeating -- agari-yame, as Mahjong Soul plays it: in the final
 * round once that puts them at the goal, and at the extra wind's hard stop
 * regardless. (Inside sudden death the goal already ended it.) A dealer who
 * is not 1st after the win repeats as usual, and so does one who stayed
 * tenpai through a draw: Mahjong Soul has no tenpai-yame.
 *
 * `dealerWon` is the dealer's seat when the dealer is among this hand's
 * winners, otherwise null.
 */
function endCheck(
  scores: Delta, round: Round, config: MatchConfig, dealerPassed: boolean, dealerWon: Seat | null,
): EndReason | null {
  if (scores.some((score) => score < 0)) return 'bust';

  const reached = scores.some((score) => score >= config.goalScore);
  const final = finalRound(config.length, config.players);
  // Ties by seat, as the final placements break them.
  const dealerTop = dealerWon !== null && placements(scores, [])[0]!.seat === dealerWon;

  if (isSuddenDeath(round, config.length)) {
    // Already past the nominal end: any hand that puts somebody over finishes it.
    if (reached) return 'final_round';
    // The extra wind is the only one: its last round is the hard stop.
    if (isExtensionEnd(round, config.length, config.players) && (dealerPassed || dealerTop)) return 'final_round';
    return null;
  }

  const atFinal = windIndex(round.wind) === windIndex(final.wind) && round.number === final.number;
  if (!atFinal || !reached) return null;
  return dealerPassed || dealerTop ? 'final_round' : null;
}

/** Notes on the adjustments `settleTable` writes, which is how undo finds them. */
export const LEFTOVER_NOTE = 'Riichi sticks left on the table, to 1st';
export const UNPLAYED_NOTE = 'Riichi declared for a hand never played';

/**
 * The end of a match: sticks still on the table go to whoever is 1st (ties to
 * the earlier seat, as in the standings).
 *
 * Written as adjustments, so the rows -- which rebuild scores from hand deltas
 * plus adjustments -- come out as the table did. The award moves the live
 * score. A declaration for a hand that was never played (a manual end) came
 * off its player's score when it was made, but no hand row holds it; its
 * adjustment records that for the rebuild without moving the live score twice.
 */
function settleTable(state: MatchState): MatchState {
  const sticks = potOnTable(state);
  if (sticks === 0) return state;
  const afterSeq = state.hands.length;
  const first = placements(state.scores, state.config.uma)[0]!.seat;
  const scores = [...state.scores] as Delta;
  scores[first] += sticks * RIICHI_STICK;
  return {
    ...state,
    scores,
    potCarried: 0,
    pendingRiichi: [],
    adjustments: [
      ...state.adjustments,
      ...state.pendingRiichi.map((seat) => ({
        clientUuid: uuid(), afterSeq, seat, delta: -RIICHI_STICK, note: UNPLAYED_NOTE,
      })),
      { clientUuid: uuid(), afterSeq, seat: first, delta: sticks * RIICHI_STICK, note: LEFTOVER_NOTE },
    ],
  };
}

/** Takes `settleTable` back, for undo: the award leaves the score, the notes go. */
function unsettleTable(state: MatchState): MatchState {
  const afterSeq = state.hands.length;
  const settled = (a: Adjustment) => a.afterSeq === afterSeq
    && (a.note === LEFTOVER_NOTE || a.note === UNPLAYED_NOTE);
  const scores = [...state.scores] as Delta;
  let pot = 0;
  for (const a of state.adjustments.filter(settled)) {
    if (a.note === LEFTOVER_NOTE) { scores[a.seat] -= a.delta; pot += a.delta / RIICHI_STICK; }
  }
  const unplayed = state.adjustments.filter((a) => settled(a) && a.note === UNPLAYED_NOTE).map((a) => a.seat);
  return {
    ...state, scores,
    adjustments: state.adjustments.filter((a) => !settled(a)),
    potCarried: pot - unplayed.length,
    pendingRiichi: unplayed,
  };
}

export interface RecordResult {
  state: MatchState;
  row: HandRow;
}

export function recordHand(state: MatchState, input: HandInput, now = new Date(),
                           rng: Rng = Math.random): RecordResult {
  const players = state.config.players;
  const dealer = dealerOf(state.round, players);
  const riichiSeats = [...state.pendingRiichi];
  const potBefore = state.potCarried + riichiSeats.length;
  const delta = deltaFor(input, state, dealer, potBefore);

  const mode = input.kind === 'win' ? input.mode : undefined;
  const collectsPot = input.kind === 'win';

  // Winners in seat order, whatever order they were entered in. The order means
  // nothing -- the honba and odd stick already went by turn order in the delta --
  // so it is fixed here, where the database can reproduce it: `hand_wins` has no
  // column to remember an arbitrary one.
  const wins: WinRow[] = input.kind === 'win'
    ? [...input.wins].sort((a, b) => a.winner - b.winner).map(({ winner, value }) => ({
        winnerSeat: winner,
        han: value.han,
        fu: value.fu,
        level: value.level,
        basePoints: value.source === 'manual'
          ? value.basePoints
          : baseFromResult(value.level, value.han, value.fu),
        pointsWon: paymentTotal(value.payment, players),
        isManual: value.source === 'manual',
        winnerOpen: value.open,
        handTiles: value.source === 'scored' ? value.handTiles : null,
        situationFlags: value.source === 'scored' ? value.flags : null,
        yakus: value.source === 'scored' ? value.yakus : [],
      }))
    : input.kind === 'nagashiMangan'
      ? [{
          winnerSeat: input.winner,
          han: null,
          fu: null,
          level: 'mangan',
          basePoints: LIMIT_BASE.mangan!,
          pointsWon: paymentTotal(nagashiPayment(input.winner, dealer), players),
          isManual: true,
          winnerOpen: null,
          handTiles: null,
          situationFlags: null,
          yakus: [],
        }]
      : [];

  const row: HandRow = {
    clientUuid: uuid(),
    seq: state.hands.length + 1,
    roundWind: state.round.wind,
    roundNumber: state.round.number,
    honba: state.honba,
    riichiPotBefore: potBefore,
    outcome: outcomeOf(input, mode),
    dealInSeat: input.kind === 'win' ? input.dealIn : null,
    wins,
    scoreDelta: delta,
    riichiSeats,
    tenpaiSeats:
      input.kind === 'exhaustiveDraw' || input.kind === 'nagashiMangan'
        ? [...input.tenpai].sort((a, b) => a - b) : [],
    abortiveReason: input.kind === 'abortiveDraw' ? input.reason : null,
    recordedAt: now.toISOString(),
    ...(state.yakuWall
      ? (({ dora, ura }) => ({ yakuDora: dora, yakuUra: ura }))(revealedOf(state.yakuWall))
      : { yakuDora: [], yakuUra: [] }),
  };

  // The sticks were deducted at declaration time; only the rest of the delta is new.
  const paid = alreadyPaid(players, riichiSeats);
  const scores = applyDelta(state.scores, deltaOf(players, (s) => delta[s] - paid[s]));

  const repeats = dealerRepeats(input, dealer);
  const dealerWon = input.kind === 'win' && input.wins.some((w) => w.winner === dealer) ? dealer : null;
  const endReason = endCheck(scores, state.round, state.config, !repeats, dealerWon);
  // A hand that ends the match leaves the round where it was: there is no
  // next round, and advancing would name one that was never played ("East 4
  // -> South 1" on an East match's last hand).
  const round = repeats || endReason ? state.round : nextRound(state.round, players);

  const next: MatchState = {
    ...state,
    round,
    honba: nextHonba(input, state.honba, repeats),
    // A win clears the table; every kind of draw leaves the sticks on it.
    potCarried: collectsPot ? 0 : potBefore,
    pendingRiichi: [],
    // The next hand's wall; none once the match is over.
    yakuWall: endReason ? null : wallFor(state.config, rng),
    scores,
    hands: [...state.hands, row],
    status: endReason ? 'finished' : 'in_progress',
    endReason,
    endedAt: endReason ? now.toISOString() : null,
  };
  return { state: endReason ? settleTable(next) : next, row };
}

/**
 * Drops the last hand and puts the table back exactly as it was.
 *
 * The row itself holds the round, honba and pot it was played under, so nothing
 * has to be replayed -- and the riichi declarations it recorded go back to
 * pending, since at the table those sticks would still be out.
 */
export function undoLastHand(state: MatchState, rng: Rng = Math.random): MatchState {
  const row = state.hands.at(-1);
  if (!row) return state;
  // A hand that ended the match also settled the table; that goes first.
  if (state.status === 'finished') state = unsettleTable(state);
  return {
    ...state,
    round: { wind: row.roundWind, number: row.roundNumber },
    honba: row.honba,
    potCarried: row.riichiPotBefore - row.riichiSeats.length,
    pendingRiichi: [...row.riichiSeats],
    // The yaku that were up go back up, the ura under them; the face-down
    // rest was never recorded and is drawn again.
    yakuWall: state.config.tiktok
      ? drawWall(rng, { dora: row.yakuDora, ura: row.yakuUra }, state.config.players === 3) : null,
    scores: deltaOf(state.config.players, (s) =>
      state.scores[s] - row.scoreDelta[s] + alreadyPaid(state.config.players, row.riichiSeats)[s]),
    hands: state.hands.slice(0, -1),
    status: 'in_progress',
    endReason: null,
    endedAt: null,
  };
}

// --- manual control ---

export function adjustScore(
  state: MatchState, seat: Seat, delta: number, note = '',
): MatchState {
  if (delta === 0) return state;
  const scores = [...state.scores] as Delta;
  scores[seat] += delta;
  return {
    ...state,
    scores,
    adjustments: [
      ...state.adjustments,
      { clientUuid: uuid(), afterSeq: state.hands.length, seat, delta, note },
    ],
  };
}

/**
 * Corrects the whole table at once, from the target each seat should hold.
 *
 * One `adjustments` row per seat that actually moved, so the timeline still
 * accounts for the points. The caller is expected to have checked that the
 * totals balance; this does not enforce it, because a genuinely lost stick is a
 * thing that happens and refusing to record it would be worse.
 */
export function adjustScores(
  state: MatchState, targets: readonly number[], note = '',
): MatchState {
  let next = state;
  for (const seat of seatsIn(state)) {
    const delta = (targets[seat] ?? state.scores[seat]) - state.scores[seat];
    if (delta !== 0) next = adjustScore(next, seat, delta, note);
  }
  return next;
}

/** Passes the dealership without recording a hand, for fixing a mis-entry. */
export function advanceRoundManually(state: MatchState, rng: Rng = Math.random): MatchState {
  if (state.status !== 'in_progress') return state;
  return {
    ...state, round: nextRound(state.round, state.config.players), honba: 0,
    yakuWall: wallFor(state.config, rng),
  };
}

/** Steps the honba counter directly, for the same reason. */
export function setHonba(state: MatchState, honba: number): MatchState {
  return { ...state, honba: Math.max(0, honba) };
}

export function endMatchManually(state: MatchState, now = new Date()): MatchState {
  // Sticks still on the table go to 1st, as at any other end.
  return settleTable({
    ...state,
    yakuWall: null,
    status: 'finished',
    endReason: 'manual',
    endedAt: now.toISOString(),
  });
}

// --- a match played without the tracker ---

/** The note on the adjustments that carry an entered match's final scores. */
export const IMPORTED_NOTE = 'Final score, entered after the match';

/**
 * Why these final scores cannot be entered, or null if they can. Points move
 * in hundreds and only between players, so the scores must be whole hundreds
 * summing to what the table started with -- a typo almost never does both.
 */
export function enteredScoresProblem(config: MatchConfig, finals: readonly number[]): string | null {
  if (finals.length !== config.players || finals.some((n) => !Number.isInteger(n))) {
    return 'Every player needs a final score.';
  }
  if (finals.some((n) => n % 100 !== 0)) return 'Scores move in hundreds; check the last two digits.';
  const sum = finals.reduce((a, b) => a + b, 0);
  const expected = config.startingPoints * config.players;
  if (sum !== expected) {
    return `The scores add up to ${sum.toLocaleString()}, but ${config.players} players starting on ${
      config.startingPoints.toLocaleString()} make ${expected.toLocaleString()} (${
      sum > expected ? '+' : '−'}${Math.abs(sum - expected).toLocaleString()}).`;
  }
  return null;
}

/**
 * A match played without the tracker, from its final scores: finished, with
 * no hands, the scores reached by one adjustment per seat that moved -- so
 * `scores` is still the starting points plus the adjustments, the same as
 * for any other match, and the results, placements and MAKApoints follow
 * as they would on an end screen. Its end time stays null: how long it took
 * is not known, so no duration is ever shown for it.
 */
export function enteredMatch(
  config: MatchConfig, finals: readonly number[],
  meta: { name: string; ranked: boolean; playedAt: Date }, id = uuid(),
): MatchState {
  const started = createMatch(config, meta.playedAt, id);
  return {
    ...adjustScores(started, finals, IMPORTED_NOTE),
    status: 'finished',
    yakuWall: null,
    name: meta.name,
    ranked: meta.ranked && !config.tiktok,
    imported: true,
  };
}

// --- changing the length once the match is over ---

/**
 * A South match ended early without a South hand played can be kept as the
 * East match it turned out to be -- however far into East it got. Only the
 * length changes: the hands, the scores and the early end stand.
 */
export const canSaveAsEast = (state: MatchState): boolean =>
  state.status === 'finished' && state.endReason === 'manual' && state.config.length === 'south'
  && state.hands.every((row) => row.roundWind === 'este');

export function saveAsEast(state: MatchState): MatchState {
  if (!canSaveAsEast(state)) return state;
  return { ...state, config: { ...state.config, length: 'east' } };
}

/** Whether the dealer kept the deal after a recorded hand, read off its row. */
function rowRepeats(row: HandRow, players: PlayerCount): boolean {
  const dealer = dealerOf({ wind: row.roundWind, number: row.roundNumber }, players);
  switch (row.outcome) {
    case 'tsumo': case 'ron': return row.wins.some((w) => w.winnerSeat === dealer);
    case 'abortive_draw': return true;
    case 'exhaustive_draw': case 'nagashi_mangan': return row.tenpaiSeats.includes(dealer);
  }
}

/**
 * A finished East match carried on as a South match: back in progress, with
 * the table un-settled (`unsettleTable`: the leftover sticks go back on it),
 * at the round it would have reached had it been a South match all along.
 *
 * That is not always South 1. A match that ended at its final round left the
 * round where the last hand was played, so the next one is worked out from
 * that hand: South 1 when East 4's dealer lost the deal (the usual case, and
 * honba and sticks carry over after a draw, as between any two rounds); the
 * same round again on a dealer repeat, which can end an East match only in
 * sudden death; the next South round when sudden death had already reached
 * South. A match ended early already sits at its next round. Null when even a
 * South match would have ended there (a bust, or somebody at the goal after
 * South 4), so there is nothing to carry on.
 */
export function continueAsSouth(state: MatchState, rng: Rng = Math.random): MatchState | null {
  if (state.status !== 'finished' || state.config.length !== 'east' || state.endReason === 'bust') return null;
  const players = state.config.players;
  const config: MatchConfig = { ...state.config, length: 'south' };
  const next: MatchState = {
    ...unsettleTable(state), config, status: 'in_progress', endReason: null, endedAt: null,
    yakuWall: wallFor(config, rng),
  };
  if (state.endReason !== 'final_round') return next;
  const row = state.hands.at(-1);
  if (!row) return null;
  const played: Round = { wind: row.roundWind, number: row.roundNumber };
  const repeats = rowRepeats(row, players);
  const dealer = dealerOf(played, players);
  const dealerWon = row.wins.some((w) => w.winnerSeat === dealer) ? dealer : null;
  if (endCheck(next.scores, played, config, !repeats, dealerWon)) return null;
  return { ...next, round: repeats ? played : nextRound(played, players) };
}

export const setMatchName = (state: MatchState, name: string): MatchState =>
  ({ ...state, name });

/** A Tiktok match is never ranked, whatever it is asked. */
export const setRanked = (state: MatchState, ranked: boolean): MatchState =>
  ({ ...state, ranked: ranked && !state.config.tiktok });

// --- derived ---

export const dealerSeat = (state: MatchState): Seat =>
  dealerOf(state.round, state.config.players);

/**
 * All Last: the hand being played could be the match's last. That is its final
 * round and, past it, every hand of sudden death, any of which ends the match
 * the moment it puts somebody at the goal. The table turns red for it. Not a
 * finished match, which has no hand left to play.
 */
export function isAllLast(state: MatchState): boolean {
  if (state.status !== 'in_progress') return false;
  const { length, players } = state.config;
  if (isSuddenDeath(state.round, length)) return true;
  const final = finalRound(length, players);
  return state.round.wind === final.wind && state.round.number === final.number;
}

/** Sticks visible on the table right now, including this hand's declarations. */
export const potOnTable = (state: MatchState): number =>
  state.potCarried + state.pendingRiichi.length;

const LEVEL_RANK: readonly string[] =
  ['sinNombre', 'mangan', 'haneman', 'baiman', 'sanbaiman', 'kazoeYakuman'];

/** Anything the list does not know is a yakuman variant, so it outranks them all. */
const rankOf = (level: Level): number => {
  const at = LEVEL_RANK.indexOf(level);
  return at < 0 ? LEVEL_RANK.length : at;
};

/**
 * The biggest level among a hand's winners.
 *
 * A double ron is themed by its most expensive hand, on the reasoning that what
 * makes a hand worth spotting in the timeline is the best thing that happened
 * in it.
 */
export function topLevel(wins: readonly WinRow[]): Level | null {
  let best: Level | null = null;
  for (const win of wins) {
    if (!win.level) continue;
    if (best === null || rankOf(win.level) > rankOf(best)) best = win.level;
  }
  return best;
}

export interface BestHand {
  seat: Seat;
  win: WinRow;
  /** Which hand of the match it was. */
  seq: number;
  /** What it was worth (`handValue`). */
  value: number | null;
}

/**
 * A win's value wherever one is shown: what the winner was paid for the hand,
 * honba included -- the score screen's total. The payment already holds the
 * dealer's rate and sanma's smaller tsumo (`paymentTotal`); the honba go to
 * one winner of a multiple ron, at the match's rates, and a nagashi mangan
 * takes them as a tsumo. Riichi sticks are the table's, not the hand's.
 */
export function handValue(win: WinRow, row: HandRow,
                          config: { players: PlayerCount; tiktok?: boolean }): number | null {
  if (win.pointsWon === null) return null;
  const taker = honbaTaker(row.wins.map((w) => w.winnerSeat), row.dealInSeat, config.players);
  if (row.honba === 0 || taker !== win.winnerSeat) return win.pointsWon;
  const mode = row.dealInSeat === null ? 'tsumo' : 'ron';
  return win.pointsWon + honbaWon(honbaRatesOf(config), mode, row.honba, config.players);
}

/**
 * The biggest hand anyone made, by limit first and base points second.
 *
 * Base points rather than points won, because that is the hand's own size: a
 * dealer collects half again as much for the same hand, and honba would let a
 * long repeat flatter a small one.
 */
export function bestHand(state: MatchState): BestHand | null {
  let best: BestHand | null = null;
  let bestKey: [number, number] = [-1, -1];
  for (const row of state.hands) {
    for (const win of row.wins) {
      if (!win.level) continue;
      const key: [number, number] = [rankOf(win.level), win.basePoints ?? 0];
      if (key[0] > bestKey[0] || (key[0] === bestKey[0] && key[1] > bestKey[1])) {
        bestKey = key;
        best = { seat: win.winnerSeat, win, seq: row.seq, value: handValue(win, row, state.config) };
      }
    }
  }
  return best;
}

/** The best limit reached in the match, for `matches.max_level`. */
export const maxLevel = (state: MatchState): Level | null =>
  bestHand(state)?.win.level ?? null;

/** The table at one point of the match: everyone's score and place. */
export interface Standing {
  scores: Delta;
  /** Each seat's place, indexed by seat; ties go by seat order, as at the end. */
  places: number[];
}

/** One thing that moved the scores, in the order it happened. */
export type TimelineEvent =
  | { kind: 'hand'; row: HandRow; after: Standing }
  | {
      kind: 'adjustment';
      /** The hands played before it (its rows' `afterSeq`). */
      afterSeq: number;
      /** Made together: a table correction writes one row per seat that moved. */
      adjustments: Adjustment[];
      /** What it did to each seat. */
      delta: Delta;
      after: Standing;
    };

/**
 * The match as a story: the standings at the deal, then every hand and every
 * manual adjustment where it happened, each with the standings straight after
 * it. Adjustments made after the same hand with the same note are one event,
 * as a table correction writes a row per seat that moved. The same replay as
 * `standingsOverTime`, which keeps one entry per hand.
 */
export function timelineOf(state: MatchState): { start: Standing; events: TimelineEvent[] } {
  const seats = seatsOf(state.config.players);
  const scores = seats.map(() => state.config.startingPoints) as Delta;
  const snapshot = (): Standing => {
    const places: number[] = [];
    for (const p of placements(scores, [])) places[p.seat] = p.place;
    return { scores: [...scores] as Delta, places };
  };
  const start = snapshot();
  const events: TimelineEvent[] = [];
  const adjust = (pick: (a: Adjustment) => boolean) => {
    let group: Adjustment[] = [];
    const close = () => {
      if (group.length === 0) return;
      const delta = zeroDelta(state.config.players);
      for (const a of group) { scores[a.seat] += a.delta; delta[a.seat] += a.delta; }
      events.push({ kind: 'adjustment', afterSeq: group[0]!.afterSeq, adjustments: group, delta, after: snapshot() });
      group = [];
    };
    for (const a of state.adjustments.filter(pick)) {
      const prev = group[0];
      if (prev && (prev.afterSeq !== a.afterSeq || prev.note !== a.note)) close();
      group.push(a);
    }
    close();
  };
  adjust((a) => a.afterSeq <= 0);
  state.hands.forEach((row, i) => {
    for (const seat of seats) scores[seat] += row.scoreDelta[seat];
    events.push({ kind: 'hand', row, after: snapshot() });
    // The last hand also takes any that name a hand since undone.
    adjust((a) => (i === state.hands.length - 1 ? a.afterSeq >= i + 1 : a.afterSeq === i + 1));
  });
  return { start, events };
}

/**
 * The standings at the start and after every hand: `hands.length + 1` entries,
 * the first being the deal-in scores.
 *
 * A replay of the rows, which is all they are for: each hand's `scoreDelta`
 * already includes its riichi sticks, and an adjustment counts from the hand
 * it was made after (`afterSeq`), so the last entry of a finished match is
 * its final scores. Live riichi sticks of the hand in progress are left out:
 * they belong to no hand yet.
 */
export function standingsOverTime(state: MatchState): Standing[] {
  const seats = seatsOf(state.config.players);
  const scores = seats.map(() => state.config.startingPoints) as Delta;
  const adjust = (afterSeq: number) => {
    for (const a of state.adjustments) if (a.afterSeq === afterSeq) scores[a.seat] += a.delta;
  };
  const snapshot = (): Standing => {
    const places: number[] = [];
    for (const p of placements(scores, [])) places[p.seat] = p.place;
    return { scores: [...scores] as Delta, places };
  };
  adjust(0);
  const out = [snapshot()];
  state.hands.forEach((row, i) => {
    for (const seat of seats) scores[seat] += row.scoreDelta[seat];
    adjust(i + 1);
    out.push(snapshot());
  });
  return out;
}
