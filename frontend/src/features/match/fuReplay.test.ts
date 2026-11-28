import { beforeAll, describe, expect, it } from 'vitest';
import { createScorer, type Scorer } from '../../scorer/engine';
import { nodeSwiplFactory } from '../../scorer/engine.node';
import { decodeHandTiles } from '../hand/handTiles';
import { agreedFuParts, replayQuery } from './fuReplay';

let scorer: Scorer;
beforeAll(async () => { scorer = await createScorer(nodeSwiplFactory); }, 60_000);

const replay = (tiles: string, yakus: string[], over: object = {}) => {
  const hand = { ...decodeHandTiles(tiles, false), seatWind: 'sur' as const, roundWind: 'este' as const,
    winMode: 'ron' as const, ...over };
  const query = replayQuery(hand, yakus);
  expect(query).not.toBeNull();
  const outcome = scorer.score(query!);
  return outcome.ok ? outcome.result : null;
};

describe('a recorded hand put to the engine again', () => {
  it('gives the fu breakdown of a closed ron', () => {
    const result = replay('m2m2m3m4p3p4p5s3s4s5m6m7m8m5', ['pinfu', 'tanyao', 'sanshokuDoujun']);
    expect(result?.fu).toBe(30);
    expect(result?.fuParts.map((p) => p.fu)).toEqual([20, 10]);
  });

  it('puts the riichi back from the yaku, without which the hand has none', () => {
    // A closed hand whose only yaku is riichi: a North triplet, a tanki wait.
    const tiles = 'm1m2m3p4p5p6s7s8s9nnns9s9';
    expect(replay(tiles, [])).toBeNull();
    expect(replay(tiles, ['riichi'])?.yakus.map((y) => y.yaku)).toContain('riichi');
  });

  it('keeps the breakdown only when it agrees with the recorded fu', () => {
    const answer = { fu: 30, fuParts: [{ concept: 'base' as const, fu: 20 }] };
    expect(agreedFuParts(answer as never, 30)).toHaveLength(1);
    expect(agreedFuParts(answer as never, 40)).toEqual([]);
    expect(agreedFuParts(null, 30)).toEqual([]);
    expect(agreedFuParts(answer as never, null)).toEqual([]);
  });
});
