/**
 * A tap and a hold on one button, shared by the table's player boxes (tap for
 * riichi, hold for the win) and the tile keyboard (hold for the red five).
 */
import { type MouseEvent, type PointerEvent, useEffect, useRef } from 'react';

/** How long a press has to last to be a hold rather than a tap. */
export const HOLD_MS = 500;
/** A finger that wanders this far (px) is not holding still. */
const HOLD_SLOP = 10;

/**
 * A tap and a hold on one button: `onTap` on a plain tap (or Enter / Space),
 * `onHold` once a press has lasted `HOLD_MS`, and then not the tap the
 * release would otherwise make.
 *
 * A right click, or the keyboard's menu key, is a hold too -- the way in from
 * a computer. Android sends the same `contextmenu` for a long press, often
 * before the timer runs out; that one finishes the hold early instead of
 * firing it twice.
 */
export function useTapOrHold(onTap: () => void, onHold: () => void) {
  const timer = useRef<number | null>(null);
  const from = useRef<{ x: number; y: number } | null>(null);
  /** The press became a hold, so the click its release makes is not a tap. */
  const held = useRef(false);

  const stop = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    from.current = null;
  };
  const hold = () => {
    stop();
    held.current = true;
    navigator.vibrate?.(15);
    onHold();
  };
  useEffect(() => stop, []);

  return {
    onPointerDown: (e: PointerEvent) => {
      held.current = false;
      if (e.button !== 0) return;
      from.current = { x: e.clientX, y: e.clientY };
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
