// a finger held still on a page, for its menu (pagemenu.ts): told while the finger is still down, where an
// engine left to itself sends its contextmenu only once the finger lifts - webkitgtk does, and chromium on
// windows. read from touches, which every engine sends for a finger
export const HOLD = 2000;
// further than this and the finger is scrolling or dragging, not holding: the same as a tap's
const SLOP = 10;
// an engine's own contextmenu for the finger comes within this of it lifting
const AFTER = 800;

export interface Hold {
  // whether a finger is down, or only just lifted: a contextmenu now is the engine's own for that finger, which
  // this answers instead
  touching(): boolean;
  detach(): void;
}

// held is told where the finger is, and given what comes true once it lifts
export function attachHold(target: HTMLElement, held: (x: number, y: number, lifted: Promise<void>) => void): Hold {
  let timer: number | undefined;
  let start: { x: number; y: number } | null = null;
  let lift: (() => void) | null = null;
  let down = false;
  let liftedAt = -Infinity;

  const stop = () => {
    window.clearTimeout(timer);
    start = null;
  };

  const touchStart = (event: TouchEvent) => {
    stop();
    down = true;
    // a second finger is a pinch, and a flash movie keeps what is done on it
    if (event.touches.length !== 1 || lift || (event.target as Element).closest?.(".embed-flash")) return;
    const { clientX: x, clientY: y } = event.touches[0];
    start = { x, y };
    timer = window.setTimeout(() => {
      start = null;
      held(x, y, new Promise((resolve) => { lift = resolve; }));
    }, HOLD);
  };

  const touchMove = (event: TouchEvent) => {
    // the menu is up: a finger still down under it moves nothing
    if (lift && event.cancelable) event.preventDefault();
    const finger = event.touches[0];
    if (start && finger && Math.hypot(finger.clientX - start.x, finger.clientY - start.y) > SLOP) stop();
  };

  const touchEnd = (event: TouchEvent) => {
    stop();
    if (event.touches.length) return;
    down = false;
    liftedAt = performance.now();
    if (!lift) return;
    // no click made up from a finger that only let go of the menu it opened
    if (event.cancelable) event.preventDefault();
    lift();
    lift = null;
  };

  target.addEventListener("touchstart", touchStart, { passive: true });
  target.addEventListener("touchmove", touchMove, { passive: false });
  target.addEventListener("touchend", touchEnd, { passive: false });
  target.addEventListener("touchcancel", touchEnd);
  return {
    touching: () => down || performance.now() - liftedAt < AFTER,
    detach() {
      stop();
      target.removeEventListener("touchstart", touchStart);
      target.removeEventListener("touchmove", touchMove);
      target.removeEventListener("touchend", touchEnd);
      target.removeEventListener("touchcancel", touchEnd);
    },
  };
}
