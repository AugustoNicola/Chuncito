/**
 * The fu breakdown of a hand read back from a match, which the hand row does
 * not keep. Its tiles, dora and kita are kept (`handTiles`), and its yaku
 * say which of the situational flags were set -- riichi, ippatsu, the last
 * draw, a kan, the first round -- so the hand can be put to the engine
 * again exactly as it was scored.
 *
 * Only the breakdown is taken from the answer, and only when the engine's fu
 * is the recorded fu: the review shows what was recorded, and a breakdown
 * that disagreed with it would be worse than none.
 */
import type { FuPart, Rule, ScoreQuery } from '../../scorer/types';
import { type HandState, type RiichiChoice, toSituation, winningTile } from '../hand/handState';

/** The riichi a hand's yaku say it was won under. */
function riichiOf(yakus: ReadonlySet<string>): RiichiChoice {
  if (yakus.has('dobleRiichi')) return 'dobleRiichi';
  if (yakus.has('riichiAbierto') || yakus.has('riichiAbiertoRon')) return 'riichiAbierto';
  if (yakus.has('riichi')) return 'riichi';
  return 'none';
}

/**
 * The query the hand was scored with, rebuilt: `hand` is its tiles with the
 * seat, round and win mode already set; the rest comes from its yaku.
 */
export function replayQuery(hand: HandState, yakuAtoms: readonly string[]): ScoreQuery | null {
  const tile = winningTile(hand);
  if (!tile) return null;
  const yakus = new Set(yakuAtoms);
  const state: HandState = {
    ...hand,
    riichi: riichiOf(yakus),
    ippatsu: yakus.has('ippatsu'),
    chankan: yakus.has('chankan'),
    rinshan: yakus.has('rinshan'),
    lastDraw: yakus.has('haitei') || yakus.has('houtei'),
    firstRound: yakus.has('tenhou') || yakus.has('chiihou') || yakus.has('renhou'),
  };
  // The one house rule there is shows in the yaku it makes.
  const rules: Rule[] = yakus.has('riichiAbiertoRon') ? ['riichiAbiertoRonYakuman'] : [];
  return {
    hand: { concealed: state.concealed, melds: state.melds },
    winningTile: tile,
    mode: state.winMode,
    situation: toSituation(state),
    rules,
  };
}

/** The breakdown, when the engine's answer agrees with the recorded fu; else none. */
export function agreedFuParts(answer: { fu: number; fuParts: FuPart[] } | null, recordedFu: number | null): FuPart[] {
  if (!answer || recordedFu === null || answer.fu !== recordedFu) return [];
  return answer.fuParts;
}
