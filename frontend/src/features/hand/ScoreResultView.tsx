/**
 * The score screen: the hand, then the totals (a limit hand burning on top),
 * then the yaku list, themed by limit hand.
 *
 * dora / akaDora / uraDora are separated from real yaku, matching how the engine
 * already sorts them and how online clients present them.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Payment, ScoreResult } from '../../scorer/types';
import { PSEUDO_YAKU } from '../../scorer/types';
import { HONBA, type HonbaRates, honbaExtra, paymentTotal } from '../match/scoring';
import { type YakuDora, type YakuDoraKind, yakuDoraKind } from '../match/yakuWall';
import { fuPartName, isYakumanLevel, levelName, levelTier, yakuName } from './yakuNames';
import { inYakuOrder } from './yakuOrder';
import { HandSummary } from './HandDisplay';
import { Flames } from './Flames';
import type { HandState } from './handState';

/**
 * How the total splits. Omitted for a ron, where "<seat> ron" already says the
 * discarder pays all of it.
 */
function paymentSplit(payment: Payment): string | null {
  switch (payment.kind) {
    case 'ron': return null;
    case 'tsumoDealer': return `${payment.each.toLocaleString()} all`;
    case 'tsumo':
      return `${payment.nonDealer.toLocaleString()} / ${payment.dealer.toLocaleString()}`;
  }
}

/**
 * The payment with the honba on top: `extra` is the discarder's whole extra
 * on a ron, each payer's on a tsumo (`honbaExtra`).
 */
function withHonba(payment: Payment, extra: number): Payment {
  switch (payment.kind) {
    case 'ron': return { kind: 'ron', total: payment.total + extra };
    case 'tsumoDealer': return { kind: 'tsumoDealer', each: payment.each + extra };
    case 'tsumo': return { kind: 'tsumo', nonDealer: payment.nonDealer + extra, dealer: payment.dealer + extra };
  }
}

/**
 * Who won, and on a ron who paid. The tracker knows both, so the score names
 * them; the plain calculator has nobody to name.
 */
export interface ScoreAttribution {
  winner: string;
  /** Absent on a tsumo. */
  dealIn?: string;
}

/** "NEW", in gold, beside a yaku the winner has never won with before. */
export function NewMark() {
  return <span className="yaku__new" title="The first time this player wins with it">New</span>;
}

/**
 * "DORA" or "URA" beside a yaku a Tiktok match's wall made worth 2 han more,
 * in the colour of the dora line of the same kind.
 */
export function YakuDoraMark({ kind }: { kind: YakuDoraKind }) {
  return (
    <span className="yaku__dora" data-kind={kind}
          title={kind === 'dora' ? 'A revealed yaku dora: +2 han' : 'An ura yaku, after riichi: +2 han'}>
      {kind === 'dora' ? 'Dora' : 'Ura'}
    </span>
  );
}

/**
 * The wall as it stood for this hand, under the yaku: what was face up, and
 * after a riichi what lay beneath. Said even when the hand has none of them,
 * so a win that missed one does not leave anybody wondering.
 */
export function YakuWallLine({ wall }: { wall: YakuDora & { riichi: boolean } }) {
  return (
    <div className="score__wall">
      <span className="score__walllabel">Yaku dora</span>
      <span>{wall.dora.map(yakuName).join(' · ')}</span>
      {wall.riichi && (
        <>
          <span className="score__walllabel">Ura</span>
          <span>{wall.ura.map(yakuName).join(' · ')}</span>
        </>
      )}
    </div>
  );
}

/**
 * A limit hand's glowing frame round the screen. Revealed, it arrives with
 * the result: flaring up with the total's burst, then settling into its
 * breathing. Whether it arrives is settled when it first appears, so the
 * reveal ending under it does not restart its breathing.
 */
function LimitFrame({ arrive }: { arrive: boolean }) {
  const [arriving] = useState(arrive);
  return <div className={`limitframe${arriving ? ' limitframe--arrive' : ''}`} aria-hidden="true" />;
}

/** The reveal's pace: one yaku a second, as Mahjong Soul has it. */
const STEP_MS = 1000;
/** The buttons come this long after the result, and the reveal ends this long after them. */
const ACTIONS_MS = 500;
const SETTLE_MS = 500;

/**
 * Where the reveal is: 0 is the hand alone, 1..n each yaku line in turn,
 * then the fu lines, the opening of the result's room, the result, the
 * buttons, and `done`. Any tap or key skips to the end, and so does a
 * `false` start.
 */
function useReveal(on: boolean, yakuLines: number, hasFu: boolean) {
  const fu = yakuLines + 1;
  const open = hasFu ? fu + 1 : fu;
  const result = open + 1;
  const actions = result + 1;
  const done = actions + 1;
  const [step, setStep] = useState(on ? 0 : done);
  useEffect(() => {
    if (!on) return;
    const at = (s: number) =>
      s <= result ? s * STEP_MS
        : s === actions ? result * STEP_MS + ACTIONS_MS
        : result * STEP_MS + ACTIONS_MS + SETTLE_MS;
    const timers: number[] = [];
    for (let s = 1; s <= done; s++) timers.push(window.setTimeout(() => setStep(s), at(s)));
    // The tap that skips shows the buttons at once, perhaps right under the
    // finger: its click must not press one. That click is swallowed if it
    // lands on them, and only it -- or, should none come, nothing once the
    // finger has been up a moment. Anything else it lands on (a Back that
    // was there all along) still takes it.
    const unswallow = () => window.removeEventListener('click', swallow, true);
    function swallow(e: Event) {
      if (e.target instanceof Element && e.target.closest('.score__actions')) {
        e.preventDefault();
        e.stopPropagation();
      }
      unswallow();
    }
    const lifted = () => {
      window.removeEventListener('pointerup', lifted, true);
      window.removeEventListener('pointercancel', lifted, true);
      timers.push(window.setTimeout(unswallow, 350));
    };
    const skip = (e: Event) => {
      timers.forEach(clearTimeout);
      setStep(done);
      stop();
      if (e.type === 'pointerdown') {
        window.addEventListener('click', swallow, true);
        window.addEventListener('pointerup', lifted, true);
        window.addEventListener('pointercancel', lifted, true);
      }
    };
    // Capturing, so the tap that skips is the first thing to see it.
    const stop = () => {
      window.removeEventListener('pointerdown', skip, true);
      window.removeEventListener('keydown', skip, true);
    };
    window.addEventListener('pointerdown', skip, true);
    window.addEventListener('keydown', skip, true);
    timers.push(window.setTimeout(stop, at(done)));
    return () => {
      timers.forEach(clearTimeout);
      stop();
      unswallow();
      window.removeEventListener('pointerup', lifted, true);
      window.removeEventListener('pointercancel', lifted, true);
    };
    // Once, on arrival: the score on screen does not change under it.
  }, []);
  const revealing = step < done;
  /** A part's class while revealing: unseen (keeping its place) before `from`, then arriving. */
  const part = (from: number, how: 'pop' | 'fade') =>
    !revealing ? '' : step >= from ? ` reveal--${how}` : ' reveal--wait';
  return { revealing, part, shown: (from: number) => step >= from, fu, open, result, actions };
}

export function ScoreResultView({
  result, hand, attribution, honba = 0, honbaRates, onBack, onConfirm, confirmLabel, onAddAnother, isNewYaku,
  yakuDora, showTiles = true, reveal = false, expectFu = false,
}: {
  result: ScoreResult;
  /**
   * Honba on the table that this win collects. Only the tracker knows them;
   * the plain calculator, and a multiple ron's winner further from the
   * discarder, get none.
   */
  honba?: number;
  /** Omitted by the limit-theming preview; the score stands on its own. */
  hand?: HandState;
  attribution?: ScoreAttribution;
  /** Back to the hand being built. A hand read back from a match has none. */
  onBack?: () => void;
  /** False for a hand that was typed in as han and fu: there are no tiles. */
  showTiles?: boolean;
  /** Set when the score is about to be recorded against a match. */
  onConfirm?: () => void;
  confirmLabel?: string;
  /**
   * Set during a multiple ron: puts this hand aside and goes back for the next
   * winner's, instead of ending the flow here.
   */
  onAddAnother?: () => void;
  /** Marks a yaku the winner has never won with before. The tracker's only. */
  isNewYaku?: (yaku: string) => boolean;
  /** Defaults to the table's own. */
  honbaRates?: HonbaRates;
  /** A Tiktok match's wall for this hand, and whether the winner declared riichi. */
  yakuDora?: YakuDora & { riichi: boolean };
  /**
   * Reveals the score a part at a time, Mahjong Soul's way: the hand, each
   * yaku a second apart, the fu, then the result and the buttons. The
   * tracker's, on scoring a win, and a hand reviewed from a match; a tap
   * shows it all at once.
   */
  reveal?: boolean;
  /**
   * Fu lines that are still on their way (a reviewed hand's, asked of the
   * engine): the reveal keeps their turn for them.
   */
  expectFu?: boolean;
}) {
  const real = inYakuOrder(result.yakus.filter((y) => !PSEUDO_YAKU.has(y.yaku)));
  const extras = inYakuOrder(result.yakus.filter((y) => PSEUDO_YAKU.has(y.yaku)));
  const title = levelName(result.level);
  // The engine reads dealership straight off the seat wind.
  const seat = hand ? (hand.seatWind === 'este' ? 'Dealer' : 'Non-dealer') : null;
  const winType = hand?.winMode === 'tsumo' ? 'tsumo' : 'ron';
  const players = hand?.sanma ? 3 : 4;
  const honbaEach = honba > 0 ? honbaExtra(honbaRates ?? HONBA[players], winType, honba) : 0;
  const extra = honbaEach > 0 ? honbaEach.toLocaleString() : null;
  // What the winner is paid, honba included: the big number and the split.
  const paid = withHonba(result.payment, honbaEach);
  const split = paymentSplit(paid);
  const doraKind = (yaku: string) =>
    (yakuDora ? yakuDoraKind(yaku, yakuDora, yakuDora.riichi) : null);
  const steps = useReveal(reveal, real.length + extras.length,
    result.fuParts.length > 0 || yakuDora !== undefined || expectFu);
  const { part, shown } = steps;
  // The result's burst centres on the total, wherever the title above has
  // put it: measured as it arrives.
  const resultRef = useRef<HTMLDivElement>(null);
  const pointsRef = useRef<HTMLSpanElement>(null);
  const resultShown = shown(steps.result);
  useLayoutEffect(() => {
    const box = resultRef.current, points = pointsRef.current;
    if (!box || !points || !steps.revealing) return;
    const b = box.getBoundingClientRect(), p = points.getBoundingClientRect();
    box.style.setProperty('--burst-y', `${p.top + p.height / 2 - b.top}px`);
  }, [resultShown]);
  const tier = levelTier(result.level);
  // Until the result's turn, the yaku sit straight under the hand, lifted
  // over the result's room by its height and the gap; then they are let down
  // into place (a transform, for a phone) to open the room for it. Measured
  // on arrival, and again once the title's face has loaded.
  const yakusRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!steps.revealing) return;
    const measure = () => {
      const box = resultRef.current, yakus = yakusRef.current;
      if (box && yakus) yakus.style.setProperty('--lift', `${box.offsetHeight + 16}px`);
    };
    measure();
    void document.fonts?.ready.then(measure);
  }, []);
  const lowered = !steps.revealing ? '' : shown(steps.open) ? ' reveal--lowering' : ' reveal--lifted';

  return (
    <div className="score" data-tier={tier} data-reveal={steps.revealing ? '' : undefined}>
      {/* A limit hand frames the screen in its colour, as All Last does in red. */}
      {tier !== 'none' && shown(steps.result) && <LimitFrame arrive={steps.revealing} />}
      {hand && showTiles && <HandSummary state={hand} />}

      {/* The result straight under the hand, the yaku that make it after:
          a limit hand's fire is the first thing on the screen. */}
      <div className={`score__result${part(steps.result, 'pop')}`} ref={resultRef}>
      {title && (
        // The title stands in front of its own fire; only limit hands have a
        // title, so an ordinary hand never pays for the flames -- nor one
        // still waiting to be revealed.
        <div className="blaze">
          {shown(steps.result) && <Flames text={title} />}
          <div className={`score__title${isYakumanLevel(result.level) ? ' score__title--yakuman' : ''}`}
               data-burns="">
            {title}
          </div>
        </div>
      )}

      <div className="score__totals">
        <span className="score__hanfu">
          {result.han} han
          {/* Fu is 0 whenever a yakuman applies, so showing it would be noise. */}
          {result.fu > 0 && ` · ${result.fu} fu`}
        </span>
        {/* A limit hand's total sits in a lens flare (theme.css). */}
        <span className="score__flare">
          <span className="score__points" ref={pointsRef}>{paymentTotal(paid, players).toLocaleString()}</span>
        </span>
        {attribution && (
          <span className="score__who">
            <span className="score__winner">{attribution.winner}</span>
            {attribution.dealIn !== undefined
              ? <> off <span className="score__dealin">{attribution.dealIn}</span>’s discard</>
              : ', self-drawn'}
          </span>
        )}
        {seat && <span className="score__seat">{seat} {winType}</span>}
        {split && <span className="score__breakdown">{split}</span>}
        {/* The honba are in the total and the split above; this says how much. */}
        {extra && (
          <span className="score__honba">
            +{extra}{winType === 'tsumo' ? ' all' : ''} due to {honba} honba
          </span>
        )}
      </div>
      </div>

      <div className={`score__yakus${part(real.length + extras.length > 0 ? 1 : steps.fu, 'fade')}${lowered}`}
           ref={yakusRef}>
        {real.map((y, i) => {
          const kind = doraKind(y.yaku);
          return (
            <div className={`score__yaku${part(i + 1, 'pop')}`} key={y.yaku} data-dora={kind ?? undefined}
                 data-yakuman={y.han >= 13 ? '' : undefined}>
              <span>
                {yakuName(y.yaku)}
                {kind && <YakuDoraMark kind={kind} />}
                {isNewYaku?.(y.yaku) && <NewMark />}
              </span>
              <span className="score__han">{y.han} han</span>
            </div>
          );
        })}
        {extras.map((y, i) => (
          <div className={`score__yaku score__yaku--extra${part(real.length + i + 1, 'pop')}`}
               data-yaku={y.yaku} key={y.yaku}>
            <span>{yakuName(y.yaku)}</span>
            <span className="score__han">{y.han} han</span>
          </div>
        ))}
        {/* How the fu were counted: secondary to the han, so muted. None for
            a yakuman, whose fu do not count. */}
        {/* ...and all of it arrives at once, quietly, after the yaku. */}
        <div className={`score__fulines${part(steps.fu, 'fade')}`}>
          {result.fuParts.length > 0 && <div className="score__divider" />}
          {result.fuParts.map((fuPart, i) => (
            <div className="score__fuline" key={i}>
              <span>{fuPartName(fuPart)}</span>
              <span className="score__fu">{fuPart.fu} fu</span>
            </div>
          ))}
          {yakuDora && (
            <>
              <div className="score__divider" />
              <YakuWallLine wall={yakuDora} />
            </>
          )}
        </div>
      </div>

      {onBack && <div className={`score__actions${part(steps.actions, 'fade')}`}>
        <button type="button" className="btn btn--wide" onClick={onBack}>
          {onConfirm ? 'Edit the hand' : 'Back to the hand'}
        </button>
        {onAddAnother && (
          <button type="button" className="btn btn--wide" onClick={onAddAnother}>
            Add another winner on this discard
          </button>
        )}
        {onConfirm && (
          <button type="button" className="btn btn--primary btn--wide" onClick={onConfirm}>
            {confirmLabel ?? 'Record this hand'}
          </button>
        )}
      </div>}
    </div>
  );
}
