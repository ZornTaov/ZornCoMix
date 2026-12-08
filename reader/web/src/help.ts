// what the keys and gestures do, written down once as data, so the help for the shelves, for the comic open
// and for everything at once are three views of one list and cannot disagree. the reader's is worked out for
// the way it is being read: the arrows and the sides of the screen as they go now, and only what the mode
// open has - a scrolled comic is scrolled the browser's own way, with no swipes of its own, though it zooms
// as a page does
import type { Settings } from "./settings";

export type Context = "library" | "reader" | "all";

// what a gesture's picture shows (helppictures.ts)
export type Gesture = "zoneLeft" | "zoneRight" | "zoneMiddle" | "doubleTap" | "swipeLeft" | "swipeRight" | "pinch"
  | "drag" | "scroll" | "wheel" | "click";

export interface Entry {
  // each a way of doing it: one key, or keys held together
  keys?: string[][];
  gesture?: Gesture;
  // said beside the picture, what is done with the finger or the mouse
  how?: string;
  does: string;
}

export interface Section {
  title: string;
  entries: Entry[];
}

export type HowRead = Pick<Settings, "mode" | "direction" | "swapZones" | "zone"> & Partial<Pick<Settings, "snapTurns">>;

// how a key is written on its key: the name keyAction is handed, as it reads on a keyboard
const LABELS: Record<string, string> = {
  ArrowRight: "→", ArrowLeft: "←", ArrowUp: "↑", ArrowDown: "↓", " ": "Space", PageDown: "Page Down",
  PageUp: "Page Up", Escape: "Esc", m: "M", f: "F", g: "G",
};
export function keyLabel(key: string): string {
  return LABELS[key] ?? key;
}

const HELP: Entry = { keys: [["?"]], does: "Show the keys and gestures for what is on screen" };

function library(): Section[] {
  return [{
    title: "The shelves",
    entries: [
      { gesture: "click", how: "Tap or click a comic", does: "Open it where you left it - one read through that has since grown opens on its first new page" },
      { gesture: "click", how: "Tap or click a folder or series", does: "Go into it" },
      { gesture: "click", how: "Tap or click ⋯ on a cover", does: "Read from the start, mark read or unread, edit its ComicInfo or cover" },
      { keys: [["←"], ["→"], ["↑"], ["↓"]], does: "Choose a comic or folder: the first key shows where you are, then the arrows move as the covers lie" },
      { keys: [["↑"]], does: "From the top row, up into the bar: ← → along it, Enter to press what is chosen, ↓ back down to the covers" },
      { keys: [["Page Up"], ["Shift", "↑"]], does: "Start of this shelf - from there, the shelf before" },
      { keys: [["Page Down"], ["Shift", "↓"]], does: "Next shelf" },
      { keys: [["Home"], ["End"]], does: "First or last on the page" },
      { keys: [["Enter"]], does: "Open the comic chosen, or go into the folder - coming back, it is still chosen" },
      { keys: [["M"]], does: "Its ⋯ menu: ↑ ↓ to a choice, Enter to take it" },
      { keys: [["Backspace"]], does: "Up a folder, or from a series or author to the top" },
      { keys: [["/"]], does: "Find a comic - ↓ from there to what was found, Esc to put the shelves back" },
      { keys: [["R"]], does: "Random: open something to read, picked from here" },
      { keys: [["U"]], does: "Refresh: look for new pages now" },
      { keys: [["Esc"]], does: "Close a ⋯ menu" },
      HELP,
    ],
  }];
}

// which side of the screen goes forward: the right reading left to right, the left reading right to left,
// and the other way round again with the zones swapped - as tapAction has it
export function leftGoesForward(how: Pick<HowRead, "direction" | "swapZones">): boolean {
  return (how.direction === "rtl") !== how.swapZones;
}

// the arrow that goes on, and the one that goes back, as keyAction has them
function arrows(direction: "ltr" | "rtl"): { on: string; back: string } {
  return direction === "rtl" ? { on: "←", back: "→" } : { on: "→", back: "←" };
}

// a turn on a page bigger than the screen, by key, tap or swipe alike
const READ_THROUGH = "Read through it first: along the row, then down and back to the start of the next - past "
  + "the last row, the next page, opened at the same zoom";

// a turn when scrolling, by key or tap alike: a screen, or with snapTurns on stopping at a page's edge in
// sight (layout.ts stripTurn). not said either way, it is on, as it is unless turned off
function scrollTurns(how: HowRead): [string, string] {
  if (how.snapTurns === false) return ["Down a screen", "Up a screen"];
  return ["Down a screen, or to the next page's top once it is in sight",
          "Up a screen, or to the end of the page above once it is in sight"];
}

function readerKeys(how: HowRead): Entry[] {
  const { on, back } = arrows(how.direction);
  const scrolling = how.mode === "webtoon";
  const [scrollOn, scrollBack] = scrollTurns(how);
  return [
    { keys: [[on], ["Space"], ["Page Down"], ["Enter"]],
      does: scrolling ? `${scrollOn} - at the very end, on into the next chapter` : "Next page" },
    { keys: [[back], ["Shift", "Space"], ["Page Up"], ["Backspace"]],
      does: scrolling ? `${scrollBack} - at the very top, back into the chapter before` : "Previous page" },
    // a page bigger than the screen is read through before it turns (reader.ts readThrough)
    ...(scrolling ? [] : [{ keys: [[on], [back]], does: READ_THROUGH }]),
    { keys: [["Shift", on]], does: "Ten pages on" },
    { keys: [["Shift", back]], does: "Ten pages back" },
    { keys: [["]"]], does: "Next chapter" },
    { keys: [["["]], does: "Start of this chapter - from there, the chapter before" },
    { keys: [["Home"]], does: "First page" },
    { keys: [["End"]], does: "Last page" },
    // the arrows in the box keep to the number, not the reading direction (layout.ts gotoStep)
    { keys: [["G"]], does: "Go to a page: type its number, or ← → for one page and ↑ ↓ or Shift with ← → for ten, "
      + "the pages around it shown as you go - Enter to go there, Esc to stay" },
    { keys: [["↓"], ["↑"]],
      does: scrolling ? "Scroll a little, gliding while held" : "Move a page taller than the screen, or a zoomed one, a little" },
    { keys: [["M"]], does: "Show or hide the menu" },
    { keys: [["Esc"]], does: "Close the menu - with it closed, back to the library" },
    { keys: [["F"]], does: "Full screen" },
    HELP,
  ];
}

function sides(how: HowRead, forward: string, backward: string): Entry[] {
  const left = leftGoesForward(how);
  return [
    { gesture: left ? "zoneLeft" : "zoneRight", how: `Tap or click the ${left ? "left" : "right"} side`, does: forward },
    { gesture: left ? "zoneRight" : "zoneLeft", how: `Tap or click the ${left ? "right" : "left"} side`, does: backward },
    { gesture: "zoneMiddle", how: "Tap or click the middle", does: "Show or hide the menu" },
  ];
}

function pagedGestures(how: HowRead): Entry[] {
  // a swipe goes on the way the page would be pulled: leftward reading left to right
  const onSwipe = how.direction === "rtl" ? "swipeRight" : "swipeLeft";
  const backSwipe = how.direction === "rtl" ? "swipeLeft" : "swipeRight";
  const onSide = leftGoesForward(how) ? "zoneLeft" : "zoneRight";
  const onWay = onSwipe === "swipeLeft" ? "left" : "right";
  return [
    ...sides(how, "Next page", "Previous page"),
    { gesture: onSide, how: "Tap a side of a page bigger than the screen, or zoomed", does: READ_THROUGH },
    { gesture: "doubleTap", how: "Double-tap the middle", does: "Zoom in there, or back out" },
    { gesture: onSwipe, how: `Swipe ${onWay}`, does: "Next page" },
    { gesture: backSwipe, how: `Swipe ${backSwipe === "swipeLeft" ? "left" : "right"}`, does: "Previous page" },
    { gesture: onSwipe, how: `Swipe ${onWay} on a page wider than the screen, or zoomed`,
      does: "Only once it is dragged to its edge, then as a tap on that side - a swipe still dragging it across just moves it" },
    { gesture: "pinch", how: "Pinch, or drag with two fingers", does: "Zoom in or out, or move with the fingers" },
    { gesture: "drag", how: "Drag", does: "Move around a zoomed page, or one bigger than the screen" },
    { gesture: "wheel", how: "Mouse wheel", does: "Turn the page - a page taller than the screen is scrolled to its end first" },
  ];
}

function scrollGestures(how: HowRead): Entry[] {
  return [
    ...sides(how, ...scrollTurns(how)),
    { gesture: "doubleTap", how: "Double-tap the middle", does: "Zoom in there, or back out" },
    { gesture: "pinch", how: "Pinch, or drag with two fingers", does: "Zoom in or out, or move with the fingers" },
    { gesture: "scroll", how: "Scroll, or drag", does: "Move through the comic, every page one under the next - and across it, zoomed" },
  ];
}

function reader(how: HowRead): Section[] {
  const mode = how.mode === "webtoon" ? "Scroll" : how.mode === "spread" ? "Two pages" : "One page";
  return [
    { title: `Keys - ${mode}, ${how.direction === "rtl" ? "right to left" : "left to right"}`, entries: readerKeys(how) },
    { title: "Touch and mouse", entries: how.mode === "webtoon" ? scrollGestures(how) : pagedGestures(how) },
  ];
}

// everything, whichever way a comic is read: the keys as they go now, with the other direction said
function all(how: HowRead): Section[] {
  const { on, back } = arrows(how.direction);
  const other = how.direction === "rtl" ? "left to right" : "right to left";
  return [
    ...library(),
    { title: "Reading - keys", entries: [
      ...readerKeys({ ...how, mode: "single" }),
      { keys: [[back], [on]], does: `Reading ${other}, the arrows swap: the comic's own direction is in the menu` },
    ] },
    { title: "Reading - One page and Two pages", entries: pagedGestures(how) },
    { title: "Reading - Scroll, where the keys that turn a page scroll a screen", entries: scrollGestures(how) },
  ];
}

export function helpSections(context: Context, how: HowRead): Section[] {
  if (context === "library") return library();
  if (context === "reader") return reader(how);
  return all(how);
}

export const helpTitles: Record<Context, string> = {
  library: "Keys and gestures - the shelves",
  reader: "Keys and gestures - reading",
  all: "Every key and gesture",
};
