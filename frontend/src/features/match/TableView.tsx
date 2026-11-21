/**
 * The table: a player box per seat around a centre box, as seen from above.
 * In sanma one side stays empty -- whichever was chosen at setup (`sidesOf`).
 *
 * Seat 0 sits at the bottom and the others run clockwise around the screen,
 * which puts the player to your right on the right -- the same arrangement every
 * online client uses, and the same one the physical table has. The boxes for the
 * facing and side players are rotated so their text faces their seat, so the
 * phone can be laid flat in the middle and still read correctly from any chair.
 */
import { type MouseEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import type { MatchState } from './matchState';
import { dealerSeat, isAllLast, potOnTable, seatsIn } from './matchState';
import type { Seat, TableSide } from './seats';
import { diceTotalsFor, roundKanji, roundLabel, roundName, seatWindOf, sidesOf } from './seats';
import { placeLabel, placesOf } from './scoring';

/** How long a press has to last to be a hold rather than a tap. */
export const HOLD_MS = 500;
/** A finger that wanders this far (px) is not holding still. */
const HOLD_SLOP = 10;

/**
 * A tap and a hold on one button: `onTap` on a plain tap (or Enter / Space),
 * `onHold` once a press has lasted `HOLD_MS`, and then not the tap the
 * release would otherwise make. `holding` is true while a press is under way,
 * for the box to show it filling up.
 *
 * A right click, or the keyboard's menu key, is a hold too -- the way in from
 * a computer. Android sends the same `contextmenu` for a long press, often
 * before the timer runs out; that one finishes the hold early instead of
 * firing it twice.
 */
function useTapOrHold(onTap: () => void, onHold: () => void) {
  const timer = useRef<number | null>(null);
  const from = useRef<{ x: number; y: number } | null>(null);
  /** The press became a hold, so the click its release makes is not a tap. */
  const held = useRef(false);
  const [holding, setHolding] = useState(false);

  const stop = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    from.current = null;
    setHolding(false);
  };
  const hold = () => {
    stop();
    held.current = true;
    navigator.vibrate?.(15);
    onHold();
  };
  useEffect(() => stop, []);

  return {
    holding,
    onPointerDown: (e: PointerEvent) => {
      held.current = false;
      if (e.button !== 0) return;
      from.current = { x: e.clientX, y: e.clientY };
      setHolding(true);
      timer.current = window.setTimeout(hold, HOLD_MS);
    },
    onPointerMove: (e: PointerEvent) => {
      if (from.current && Math.hypot(e.clientX - from.current.x, e.clientY - from.current.y) > HOLD_SLOP) stop();
    },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
    onClick: () => {
      if (held.current) { held.current = false; return; }
      onTap();
    },
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      if (timer.current !== null) hold();          // a long press, a little early
      else if (!held.current) onHold();             // a right click, the menu key
    },
  };
}

function PlayerBox({ state, seat, side, place, onOpen, onRiichi }: {
  state: MatchState;
  seat: Seat;
  side: TableSide;
  /** Where this seat stands right now; null while everyone is level. */
  place: number | null;
  onOpen: (seat: Seat) => void;
  onRiichi: (seat: Seat) => void;
}) {
  const player = state.config.seats[seat]!;
  const wind = seatWindOf(seat, state.round, state.config.players);
  const isDealer = seat === dealerSeat(state);
  const declared = state.pendingRiichi.includes(seat);
  const score = state.scores[seat];
  const live = state.status === 'in_progress';
  const dice = diceTotalsFor(wind, state.config.players);
  // A tap is the riichi -- the thing done most, mid-hand -- and a hold the
  // win, which a stray tap must not open.
  const { holding, ...press } = useTapOrHold(() => onRiichi(seat), () => onOpen(seat));

  return (
    <div className={`seat seat--${side}`} data-seat={seat}>
      <div className={`playerbox${isDealer ? ' playerbox--dealer' : ''}${declared ? ' playerbox--riichi' : ''}`}>
        <button type="button" className="playerbox__main"
                disabled={!live}
                data-holding={holding || undefined}
                aria-pressed={declared}
                aria-label={`Riichi for ${player.name}; hold to record a win`}
                {...press}>
          <span className="playerbox__info">
            <span className="playerbox__wind" aria-hidden="true">{roundKanji(wind)}</span>
            <span className="playerbox__name">
              {player.name}
              {/* The kanji alone is quick to read once you know it; the word is
                  for everyone else at the table. */}
              <span className="playerbox__windline">
                <span className="playerbox__windname">{roundName(wind)}</span>
                {/* Which dice totals land on this player, for whoever breaks the
                    wall: the count starts at the dealer, so it moves with the deal. */}
                <span className="playerbox__dice" aria-label={`Dice ${dice.join(', ')}`}>
                  {dice.join('\u2009·\u2009')}
                </span>
              </span>
            </span>
            <span className={`playerbox__score${score < 0 ? ' playerbox__score--negative' : ''}`}>
              {score.toLocaleString()}
            </span>
            {place !== null && (
              <span className="playerbox__place" data-place={place}>{placeLabel(place)}</span>
            )}
          </span>
          {/* Where the riichi button was: the hint, and with a riichi down the
              stick, the two taking turns. The strip fills while a hold is
              under way. */}
          <span className={`playerbox__riichi${declared ? ' playerbox__riichi--on' : ''}`} aria-hidden="true">
            {declared && (
              <span className="playerbox__face playerbox__face--riichi">
                <span className="playerbox__stick" />
                <span className="playerbox__riichilabel">Riichi</span>
              </span>
            )}
            <span className="playerbox__face playerbox__face--hint">Hold for win</span>
          </span>
        </button>
      </div>
    </div>
  );
}

export function TableView({ state, onOpenSeat, onRiichi, onOpenCentre }: {
  state: MatchState;
  onOpenSeat: (seat: Seat) => void;
  onRiichi: (seat: Seat) => void;
  onOpenCentre: () => void;
}) {
  const pot = potOnTable(state);
  const places = placesOf(state.scores);
  const sides = sidesOf(state.config.players, state.config.emptySide);
  const allLast = isAllLast(state);

  return (
    <div className="table">
      {seatsIn(state).map((seat) => (
        <PlayerBox key={seat} state={state} seat={seat} side={sides[seat]} place={places?.[seat] ?? null}
                   onOpen={onOpenSeat} onRiichi={onRiichi} />
      ))}

      <button type="button" className={`centre${allLast ? ' centre--alllast' : ''}`}
              disabled={state.status !== 'in_progress'}
              onClick={onOpenCentre}
              aria-label="Record a draw">
        <span className="centre__brand">
          {/* Stands in for the red dragon logo; the tile glyph is masked rather
              than drawn, so it takes the app's colour instead of its own. */}
          <span className="centre__logo" aria-hidden="true" />
          {/* The last hand says so where the wordmark was, in the red of the
              frame round the screen. */}
          {allLast ? 'All Last' : 'Chuncito'}
        </span>
        {/* The wind over a big number: the box is narrow but tall, so the
            round reads larger stacked than on one line. Still "East 1" as
            text, for the space between. */}
        <span className="centre__round" aria-label={roundLabel(state.round)}>
          <span className="centre__wind">{roundName(state.round.wind)}</span>
          {' '}
          <span className="centre__number">{state.round.number}</span>
        </span>
        <div className="centre__counters">
          <span className="centre__counter">
            <span className="centre__countername">Riichi</span>
            <span className="centre__countervalue">{pot}</span>
          </span>
          <span className="centre__counter">
            <span className="centre__countername">Honba</span>
            <span className="centre__countervalue">{state.honba}</span>
          </span>
        </div>
      </button>
    </div>
  );
}
