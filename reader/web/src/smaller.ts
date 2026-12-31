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

// the widest picture to ask for, or 0 for the page as it is: the screen's longer side in real pixels, so a
// page fitted to the width is still sharp with the screen turned either way
export function widthWanted(): number {
  if (!smallerPages()) return 0;
  return Math.ceil(Math.max(window.screen.width, window.screen.height) * (window.devicePixelRatio || 1));
}
