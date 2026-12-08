/**
 * The match so far: every hand and every manual adjustment, where it
 * happened (`timelineOf`), each with the standings straight after it.
 */
import type { HandRow, MatchConfig, MatchState, SeatPlayer, Standing, TimelineEvent, WinRow } from './matchState';
import type { KeyboardEvent } from 'react';
import { PlayerName } from '../players/PlayerName';
import { HandReview, type Reviewed, reviewable, useHandReview } from './HandReview';
import { handValue, timelineOf } from './matchState';
import { tierOf } from './eventTier';
import type { Delta } from './scoring';
import { StandingsChart } from './StandingsChart';
import { durationLabel, handDurations } from './duration';
import { levelName, levelTier, yakuName } from '../hand/yakuNames';
import { inYakuOrder } from '../hand/yakuOrder';
import { HandSummary } from '../hand/HandDisplay';
import { YakuDoraMark } from '../hand/ScoreResultView';
import { type YakuDora, wallOfRow, wonAfterRiichi, yakuDoraKind } from './yakuWall';
import { decodeHandTiles } from '../hand/handTiles';
import { PSEUDO_YAKU } from '../../scorer/types';
import type { Seat } from './seats';
import { roundLabel, seatsOf } from './seats';

const OUTCOME_LABEL: Record<HandRow['outcome'], string> = {
  tsumo: 'tsumo',
  ron: 'ron',
  exhaustive_draw: 'Exhaustive draw',
  abortive_draw: 'Abortive draw',
  nagashi_mangan: 'Nagashi mangan',
};

export function headline(row: HandRow, names: readonly string[]): string {
  const winners = row.wins.map((w) => names[w.winnerSeat]).join(' and ');
  switch (row.outcome) {
    case 'ron':
      return `${winners} ron off ${names[row.dealInSeat ?? 0]}`;
    case 'tsumo':
      return `${winners} tsumo`;
    case 'nagashi_mangan':
      return `${winners} — nagashi mangan`;
    default:
      return OUTCOME_LABEL[row.outcome];
  }
}

/** One winner's value line. A double ron shows one of these per winner. */
function WinLine({ win, value, names, showName, sanma, wall }: {
  win: WinRow; names: readonly string[]; showName: boolean; sanma: boolean;
  /** What it was worth, honba included (`handValue`). */
  value: number | null;
  /** A Tiktok hand's wall; null otherwise. */
  wall: YakuDora | null;
}) {
  const real = inYakuOrder(win.yakus.filter((y) => !PSEUDO_YAKU.has(y.yaku)));
  const level = win.level && win.level !== 'sinNombre' ? levelName(win.level) : null;

  return (
    <div className="timeline__win">
      <div className="timeline__value">
        {showName && <span className="timeline__winner">{names[win.winnerSeat]}</span>}
        {win.han !== null && (
          <span>{win.han} han{win.fu ? ` · ${win.fu} fu` : ''}</span>
        )}
        {level && <span className="timeline__level" data-tier={levelTier(win.level!)}>{level}</span>}
        {value !== null && (
          <span className="timeline__points">{value.toLocaleString()}</span>
        )}
        {win.isManual && <span className="timeline__manual" title="Value typed in">manual</span>}
      </div>
      {real.length > 0 && (
        <div className="timeline__yakus">
          {real.map((y) => {
            const kind = yakuDoraKind(y.yaku, wall, wonAfterRiichi(win));
            return (
              <span key={y.yaku} className="timeline__yaku">
                {yakuName(y.yaku)}
                {kind && <YakuDoraMark kind={kind} />}
              </span>
            );
          })}
        </div>
      )}
      {/* This is what `hand_tiles` is stored for -- reviewing the hand, and one
          day re-scoring it. */}
      {win.handTiles && <HandSummary state={decodeHandTiles(win.handTiles, sanma)} />}
    </div>
  );
}

/** Everyone on the same score: no place means anything yet. */
const level = (standing: Standing): boolean =>
  standing.scores.every((score) => score === standing.scores[0]);

/**
 * Everyone after a hand or an adjustment: the name in the colour of their
 * place (gold, silver, bronze; none while the table is level), a chevron for
 * whether it won or lost them points, and their total. Names are plain text,
 * or links in a review's adjustments (a hand's whole box opens the hand).
 */
function Deltas({ delta, after, seats, players, link = false }: {
  delta: Delta; after: Standing | undefined; seats: readonly SeatPlayer[]; players: 3 | 4;
  link?: boolean;
}) {
  return (
    <div className="timeline__deltas">
      {seatsOf(players).map((seat) => {
        const moved = delta[seat];
        const total = after?.scores[seat];
        return (
          <span key={seat} className="timeline__delta">
            <span className="timeline__seatname"
                  data-place={after && !level(after) ? after.places[seat] : undefined}>
              <span>{link ? <PlayerName seat={seats[seat]!} link /> : seats[seat]!.name}</span>
              {moved !== 0 && (
                <span className={moved > 0 ? 'timeline__move timeline__move--up' : 'timeline__move timeline__move--down'}
                      aria-label={`${moved > 0 ? 'won' : 'lost'} ${Math.abs(moved).toLocaleString()}`}>
                  {moved > 0 ? '▲' : '▼'}
                </span>
              )}
            </span>
            {total !== undefined && (
              <span className={`timeline__total${total < 0 ? ' timeline__total--negative' : ''}`}>
                {total.toLocaleString()}
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}

/**
 * A manual adjustment, in its place among the hands and pink (`--adjust`):
 * what it followed, its note, and what it did to everyone.
 */
function AdjustmentEntry({ event, hands, seats, players, link }: {
  event: Extract<TimelineEvent, { kind: 'adjustment' }>;
  hands: readonly HandRow[]; seats: readonly SeatPlayer[]; players: 3 | 4; link: boolean;
}) {
  const before = hands[event.afterSeq - 1];
  const note = event.adjustments[0]!.note;
  return (
    <li className="timeline__hand timeline__adjust" data-tier="adjust">
      <div className="timeline__head">
        <span className="timeline__round">
          {before
            ? <>After {roundLabel({ wind: before.roundWind, number: before.roundNumber })}
                {before.honba > 0 && <span className="timeline__honba">+{before.honba}</span>}</>
            : 'At the start'}
        </span>
        <span className="timeline__what">{note || 'Score adjustment'}</span>
      </div>
      <div className="timeline__value">
        {seatsOf(players).filter((seat) => event.delta[seat] !== 0).map((seat) => (
          <span key={seat}>
            {seats[seat]!.name}{' '}
            <span className={event.delta[seat] < 0 ? 'timeline__loss' : 'timeline__gain'}>
              {event.delta[seat] > 0 ? '+' : ''}{event.delta[seat].toLocaleString()}
            </span>
          </span>
        ))}
      </div>
      <Deltas delta={event.delta} after={event.after} seats={seats} players={players} link={link} />
    </li>
  );
}

function HandEntry({ row, after, duration, names, seats, config, onReview }: {
  row: HandRow;
  /** How long the hand took, in ms; null when it was not timed. */
  duration: number | null;
  /** The standings once this hand (and anything adjusted after it) was in. */
  after: Standing | undefined;
  names: readonly string[]; seats: readonly SeatPlayer[]; config: MatchConfig;
  /** Opens the hand's score, for a hand somebody won. */
  onReview?: () => void;
}) {
  // The whole box opens the hand.
  const open = onReview && reviewable(row) ? onReview : undefined;
  const sanma = config.players === 3;
  return (
    <li className={`timeline__hand${open ? ' timeline__hand--open' : ''}`} data-tier={tierOf(row)}
        {...(open ? {
          role: 'button', tabIndex: 0, 'aria-label': `Review ${headline(row, names)}`,
          onClick: open,
          onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } },
        } : {})}>
      <div className="timeline__head">
        <span className="timeline__round">
          {roundLabel({ wind: row.roundWind, number: row.roundNumber })}
          {row.honba > 0 && <span className="timeline__honba">+{row.honba}</span>}
        </span>
        <span className="timeline__what">{headline(row, names)}</span>
        {duration !== null && (
          <span className="timeline__duration" title="How long the hand took">{durationLabel(duration)}</span>
        )}
      </div>

      {row.wins.map((win) => (
        <WinLine key={win.winnerSeat} win={win} value={handValue(win, row, config)} names={names}
                 showName={row.wins.length > 1} sanma={sanma} wall={wallOfRow(row)} />
      ))}

      {/* The wall as it stood when the hand ended. The ura only once a
          riichi winner has turned them over, as at the table. */}
      {row.yakuDora.length > 0 && (
        <div className="timeline__wall">
          <span className="timeline__walllabel">Yaku dora</span>
          <span>{row.yakuDora.map(yakuName).join(' · ')}</span>
          {row.wins.some(wonAfterRiichi) && (
            <>
              <span className="timeline__walllabel">Ura</span>
              <span>{row.yakuUra.map(yakuName).join(' · ')}</span>
            </>
          )}
        </div>
      )}

      <Deltas delta={row.scoreDelta} after={after} seats={seats} players={config.players} />

      {(row.riichiSeats.length > 0 || row.tenpaiSeats.length > 0) && (
        <div className="timeline__tags">
          {row.riichiSeats.map((s: Seat) => (
            <span key={`r${s}`} className="timeline__tag timeline__tag--riichi">
              {names[s]} riichi
            </span>
          ))}
          {row.tenpaiSeats.map((s: Seat) => (
            <span key={`t${s}`} className="timeline__tag">{names[s]} tenpai</span>
          ))}
        </div>
      )}
    </li>
  );
}

/**
 * The hands and the manual adjustments, as they happened. At the table you are
 * almost always checking the last one, so a match in progress reads newest
 * first. A finished one is read as a story, East 1 down to the end -- which is
 * how the history shows it too.
 *
 * `linkPlayers` in a match review; never during the match itself.
 */
export function TimelineList({ state, linkPlayers = false, onReview }: {
  state: MatchState; linkPlayers?: boolean;
  /** Opens a won hand's score (`HandReview`), wherever the page keeps it. */
  onReview?: (r: Reviewed) => void;
}) {
  const names = state.config.seats.map((p) => p.name);
  const { events } = timelineOf(state);
  const shown = state.status === 'finished' ? events : [...events].reverse();
  const durations = handDurations(state);
  const durationOf = new Map(state.hands.map((row, i) => [row.clientUuid, durations[i] ?? null]));
  const players = state.config.players;

  return (
    <>
      {/* Always left to right from the start, whichever way the list runs. An
          entered match has no hands, only its final scores: nothing to chart. */}
      {state.hands.length > 0 && <StandingsChart state={state} events={events} />}
      {shown.length === 0 ? (
        <p className="timeline__empty">No hands recorded yet.</p>
      ) : (
        <ol className="timeline">
          {shown.map((event) => event.kind === 'hand' ? (
            <HandEntry key={event.row.clientUuid} row={event.row} after={event.after}
                       duration={durationOf.get(event.row.clientUuid) ?? null} names={names}
                       seats={state.config.seats}
                       config={state.config}
                       onReview={onReview && (() => onReview({ seq: event.row.seq }))} />
          ) : (
            <AdjustmentEntry key={event.adjustments[0]!.clientUuid} event={event} hands={state.hands}
                             seats={state.config.seats} players={players} link={linkPlayers} />
          ))}
        </ol>
      )}
    </>
  );
}

export function TimelineView({ state, onClose }: { state: MatchState; onClose: () => void }) {
  // Inside the match: the review is the timeline's own state, not the address.
  const review = useHandReview(true);
  return (
    <div className="app">
      <header className="app__bar">
        <button type="button" className="btn btn--quiet" onClick={onClose}>Back</button>
        <h1 className="app__title">Timeline</h1>
        <span className="app__barspacer" />
      </header>

      <TimelineList state={state} onReview={review.open} />
      {review.reviewed && <HandReview state={state} reviewed={review.reviewed} onBack={review.close} />}
    </div>
  );
}
