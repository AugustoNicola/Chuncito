/**
 * The tile "keyboard": one row per suit, honours last.
 *
 * Buttons disable themselves based on the armed mode and what the hand already
 * holds, and carry the reason as a tooltip so the rule is discoverable rather
 * than mysterious. A hold on a key is the Red 5 shortcut (`pressKey`).
 */
import { Tile } from '../../ui/Tile';
import { useTapOrHold } from '../../ui/useTapOrHold';
import type { Tile as TileAtom } from '../../scorer/types';
import { disabledReason, keyDisabled, keyFace, type HandState } from './handState';

// Nine per row: red fives are reached with the Red modifier, or a hold, rather
// than their own buttons, which keeps the tiles comfortably thumb-sized.
const ROWS: readonly (readonly TileAtom[])[] = [
  ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9'],
  ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'],
  ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'],
  ['e', 's', 'w', 'n', 'wh', 'g', 'r'],
];

const TILE_LABELS: Partial<Record<TileAtom, string>> = {
  e: 'East', s: 'South', w: 'West', n: 'North',
  wh: 'White dragon', g: 'Green dragon', r: 'Red dragon',
};

export function TileKeyboard({ state, onPress }: {
  state: HandState;
  onPress: (tile: TileAtom, held: boolean) => void;
}) {
  return (
    <div className="keyboard">
      {ROWS.map((row, i) => (
        // The honour row is short: the seven honours sit in the middle, the two
        // spare columns at its borders.
        <div className={`keyboard__row${row.length < 9 ? ' keyboard__row--honours' : ''}`} key={i}>
          {row.map((tile) => <Key key={tile} state={state} tile={tile} onPress={onPress} />)}
        </div>
      ))}
    </div>
  );
}

function Key({ state, tile, onPress }: {
  state: HandState;
  tile: TileAtom;
  onPress: (tile: TileAtom, held: boolean) => void;
}) {
  const { onClick, ...press } = useTapOrHold(() => onPress(tile, false), () => onPress(tile, true));
  const disabled = keyDisabled(state, tile);
  const reason = disabled ? disabledReason(state, tile) : null;
  const name = TILE_LABELS[tile] ?? tile;
  return (
    <Tile
      face={keyFace(state, tile)}
      keyTile={tile}
      disabled={disabled}
      onClick={onClick}
      buttonProps={press}
      label={reason ? `${name} — ${reason}` : name}
    />
  );
}
