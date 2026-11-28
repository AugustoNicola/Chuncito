/**
 * The order a hand's yaku are listed in, wherever they are shown in a
 * hand's own order: the score screen (the calculator and a hand's review),
 * the confirmation before a hand is recorded, and the timeline's round boxes.
 *
 * To change it, move lines. Every yaku must be listed exactly once
 * (`yakuOrder.test.ts` fails otherwise); a double yakuman sits next to its
 * single form, since the two never come together.
 *
 * It only orders the display. The engine sorts by its own table
 * (`ordenYaku/2`, which this list started as a copy of) and that is the order
 * a hand row stores, so a change here reorders every hand already recorded
 * too, and the database is never touched.
 */
export const YAKU_ORDER: readonly string[] = [
  // situational
  'menzenTsumo',
  'riichi',
  'ippatsu',
  'chankan',
  'rinshan',
  'haitei',
  'houtei',
  'dobleRiichi',
  'riichiAbierto',
  // shape and yakuhai
  'pinfu',
  'tanyao',
  'iipeikou',
  'jikazehai',
  'bakazehai',
  'haku',
  'hatsu',
  'chun',
  'sanshokuDoujun',
  'ittsuu',
  'chanta',
  'toitoi',
  'sanAnkou',
  'sanKantsu',
  'sanshokuDoukou',
  'chiitoitsu',
  'honroutou',
  'shousangen',
  'honitsu',
  'junchan',
  'ryanpeikou',
  'chinitsu',
  // yakuman
  'kokushiMusou',
  'kokushiMusouJuusanmen',
  'suuAnkou',
  'suuAnkouTanki',
  'daisangen',
  'shousuushii',
  'daisuushii',
  'tsuuiisou',
  'chinroutou',
  'ryuuiisou',
  'chuurenPoutou',
  'junseiChuurenPoutou',
  'suuKantsu',
  'tenhou',
  'chiihou',
  'renhou',
  'riichiAbiertoRon',
  // dora, always last
  'dora',
  'akaDora',
  'uraDora',
  'nukiDora',
];

const RANK = new Map(YAKU_ORDER.map((yaku, i) => [yaku, i]));

/** `yakus` in `YAKU_ORDER`; anything unlisted after the rest, as it came. */
export function inYakuOrder<T extends { yaku: string }>(yakus: readonly T[]): T[] {
  const rank = (y: T) => RANK.get(y.yaku) ?? YAKU_ORDER.length;
  return [...yakus].sort((a, b) => rank(a) - rank(b));
}
