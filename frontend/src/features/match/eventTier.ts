/**
 * Which palette a timeline event wears (`data-tier`), shared by the
 * timeline's boxes and the standings chart's bars so the two always agree.
 *
 * A limit hand is worth spotting while scrolling, so it carries its tier's
 * colour; a double ron takes its best hand's. Draws share a red one -- they are
 * the other thing you scan for, and they are not a limit of anything. A manual
 * adjustment is pink (`--adjust`). An ordinary hand has none: grey.
 */
import { levelTier } from '../hand/yakuNames';
import { type HandRow, type TimelineEvent, topLevel } from './matchState';

export function tierOf(row: HandRow): string | undefined {
  if (row.outcome === 'exhaustive_draw' || row.outcome === 'abortive_draw') return 'draw';
  const level = topLevel(row.wins);
  if (!level || level === 'sinNombre') return undefined;
  return levelTier(level);
}

export const eventTier = (event: TimelineEvent): string | undefined =>
  (event.kind === 'hand' ? tierOf(event.row) : 'adjust');
