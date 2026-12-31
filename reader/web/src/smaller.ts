// whether this device asks for huge pages made smaller, kept in this browser alone, as the theme is: a small
// laptop runs out of memory on pages a desktop shows whole
export const SMALLER_KEY = "zcm-smaller-pages";

export function smallerPages(): boolean {
  try {
    return localStorage.getItem(SMALLER_KEY) === "on";
  } catch { return false; }
}

export function chooseSmallerPages(on: boolean): void {
  try {
    if (on) localStorage.setItem(SMALLER_KEY, "on");
    else localStorage.removeItem(SMALLER_KEY);
  } catch { /* nothing to keep it in */ }
}

// a copy stretched further than this looks soft, and is worth fetching sharper
const STRETCH = 1.3;

// the width of the sharper copy to fetch for a page drawn `shown` real pixels wide, or 0 when the copy asked
// for at `base` does: judged by what is on screen, so a double tap, a pinch and a zoom by key all count.
// in steps of half a screen, so a little more zoom does not fetch the page again, and never past its own width
export function sharpWidth(shown: number, base: number, page: number): number {
  if (!base || page <= base || shown <= base * STRETCH) return 0;
  const step = base / 2;
  return Math.min(Math.ceil(shown / step) * step, page);
}

// the widest picture to ask for, or 0 for the page as it is: the screen's longer side in real pixels, so a
// page fitted to the width is still sharp with the screen turned either way
export function widthWanted(): number {
  if (!smallerPages()) return 0;
  return Math.ceil(Math.max(window.screen.width, window.screen.height) * (window.devicePixelRatio || 1));
}
