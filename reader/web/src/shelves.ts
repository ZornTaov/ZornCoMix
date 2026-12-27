// how the library is laid out, worked out apart from the page so it can be tested alone: what is being
// read at the top, then the library by folder, series or author, each in the order a reader expects -
// a series by its volumes and numbers, everything else by name with numbers read as numbers
import type { ComicSummary } from "./api";
import { libraryDefaults, type LibrarySettings } from "./librarysettings";

export type Browse = "folder" | "series" | "author" | "all";

export const BROWSE_LABELS: Record<Browse, string> = { folder: "Folders", series: "Series", author: "Authors", all: "All" };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function asNumber(text: string | null): number {
  const value = parseFloat(text ?? "");
  return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
}

// series first, so the issues of one sit together; then volume and number as numbers, so 2 comes before 10;
// then the title. a comic with no series sorts by its title among the series names
export function compareComics(a: ComicSummary, b: ComicSummary): number {
  return collator.compare(a.series ?? a.title, b.series ?? b.title)
    || asNumber(a.volume) - asNumber(b.volume)
    || asNumber(a.number) - asNumber(b.number)
    || collator.compare(a.title, b.title)
    || collator.compare(a.name, b.name);
}

export interface Reading {
  updated: ComicSummary[];
  reading: ComicSummary[];
}

// the next issue of a series read to its end: an archive never opened, straight after one read through, that
// was written after that one was finished. a comic packed a hundred pages to an archive starts a new one as it
// grows, and that is new pages as surely as the last one gaining them. one already there when the last was
// finished is only the rest of a series not read yet, and stays out
export function nextIssues(comics: ComicSummary[]): Set<string> {
  const out = new Set<string>();
  const bySeries = groupedBy(comics.filter((comic) => comic.series !== null), (comic) => `${comic.place}\n${comic.series}`);
  for (const list of bySeries.values()) {
    list.sort(compareComics);
    list.forEach((comic, at) => {
      const before = list[at - 1];
      if (before && comic.position === null && before.position !== null && before.unread <= 0
          && before.read !== null && comic.updated > before.read) out.add(comic.id);
    });
  }
  return out;
}

// what is being read: comics read to the end that have since gained pages - or gained a next issue - and
// comics read part way
export function reading(comics: ComicSummary[]): Reading {
  const out: Reading = { updated: [], reading: [] };
  const next = nextIssues(comics);
  for (const comic of comics) {
    if (next.has(comic.id)) {
      out.updated.push(comic);
      continue;
    }
    if (comic.position === null || comic.unread <= 0) continue;
    if (comic.new > 0 && comic.unread <= comic.new) out.updated.push(comic);
    else out.reading.push(comic);
  }
  out.updated.sort((a, b) => b.updated - a.updated);
  out.reading.sort((a, b) => (b.read ?? 0) - (a.read ?? 0));
  return out;
}

// comics that have gained pages lately, newest first: everything the library has been sent, read or not.
// those already under "new pages" - read to their end before they grew - are left there rather than shown twice.
// with clearRead, one read to its end is left out too: its new pages are at its end, so a comic read to there
// has had them read, and it grew after it was read only if it has pages unread again
export function recentlyUpdated(comics: ComicSummary[], now: number, shown: ComicSummary[] = [],
                                settings: Pick<LibrarySettings, "recentDays" | "clearRead"> = libraryDefaults): ComicSummary[] {
  if (settings.recentDays <= 0) return [];
  const already = new Set(shown.map((comic) => comic.id));
  const since = now - settings.recentDays * 24 * 3600;
  return comics.filter((comic) => comic.grew !== null && comic.grew >= since && !already.has(comic.id)
                                  && !(settings.clearRead && readThrough(comic)))
    .sort((a, b) => (b.grew ?? 0) - (a.grew ?? 0));
}

// how much a comic under "recently updated" gained and when: short enough for the corner of its cover, as
// "new pages" says its count there, so the line under the title can still say which folder it is from
export function grewBy(added: number, grew: number | null, now: number): { short: string; long: string } {
  const days = Math.max(0, Math.floor((now - (grew ?? 0)) / 86400));
  const when = days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  return {
    short: `+${added} ${days <= 1 ? when : `${days}d ago`}`,
    long: `+${added} page${added === 1 ? "" : "s"} ${when}`,
  };
}

export interface Group {
  key: string;
  label: string;
  comics: ComicSummary[];
}

export interface Shelf {
  // the comics this place holds, at any depth: what its "continue reading" is drawn from
  within: ComicSummary[];
  groups: Group[];
  comics: ComicSummary[];
}

function groupedBy(comics: ComicSummary[], key: (comic: ComicSummary) => string | null): Map<string, ComicSummary[]> {
  const out = new Map<string, ComicSummary[]>();
  for (const comic of comics) {
    const found = key(comic);
    if (found === null) continue;
    const list = out.get(found) ?? [];
    list.push(comic);
    out.set(found, list);
  }
  return out;
}

const UNKNOWN = "~unknown";

// one place in the library: a folder, a series, an author, or the top of any of them
export function shelf(comics: ComicSummary[], browse: Browse, path: string): Shelf {
  const byName = (groups: Group[]) => groups.sort((a, b) => collator.compare(a.label, b.label));
  if (browse === "all") return { within: comics, groups: [], comics: [...comics].sort(compareComics) };

  if (browse === "folder") {
    const within = path ? comics.filter((c) => c.place === path || c.place.startsWith(path + "/")) : comics;
    const below = groupedBy(within.filter((c) => c.place !== path), (c) => {
      const rest = path ? c.place.slice(path.length + 1) : c.place;
      return rest.split("/")[0];
    });
    const groups = [...below].map(([name, list]) => ({ key: path ? `${path}/${name}` : name, label: name, comics: list }));
    return { within, groups: byName(groups), comics: within.filter((c) => c.place === path).sort(compareComics) };
  }

  // series and authors: a group of one is just a comic, so it sits among the comics rather than behind a tile.
  // a series is only what a ComicInfo calls one - the issues of one comic, each its own archive - so a comic
  // with none is simply a comic, never grouped with another that happens to share its name
  const keyOf = browse === "series" ? (c: ComicSummary) => c.series : (c: ComicSummary) => c.author ?? UNKNOWN;
  if (path) {
    const within = comics.filter((c) => keyOf(c) === path);
    return { within, groups: [], comics: within.sort(compareComics) };
  }
  const groups: Group[] = [];
  const loose: ComicSummary[] = comics.filter((c) => keyOf(c) === null);
  for (const [key, list] of groupedBy(comics, keyOf)) {
    if (list.length > 1) groups.push({ key, label: key === UNKNOWN ? "Unknown author" : key, comics: list });
    else loose.push(...list);
  }
  return { within: comics, groups: byName(groups), comics: loose.sort(compareComics) };
}

// whether a folder or series tile offers to change the ComicInfo of every comic in it. an author's comics are
// any number of unrelated ones. a folder at the top of the library is one of its trees - the scraper's
// Uncompressed and CBZs, or any other kept beside them - and saying one thing of it says it of a whole tree,
// which no one means to do from a tile's menu. its cover is another matter, and stays on offer
export function editableTogether(browse: Browse, group: Group): boolean {
  if (browse === "series") return true;
  return browse === "folder" && group.key.includes("/");
}

// how far through a folder, series or author the reader is, as a percentage of its pages rather than an
// average of its comics, so a one-page extra read through does not count for as much as a long comic
// barely started. a comic never opened counts all its pages unread
export function readShare(comics: ComicSummary[]): number {
  let read = 0;
  let pages = 0;
  for (const comic of comics) {
    pages += comic.pages;
    if (comic.position !== null) read += Math.min(comic.position + 1, comic.pages);
  }
  return pages ? Math.round((read / pages) * 100) : 0;
}

// a comic and every one before it on the same shelf, in the shelf's own order - what "read up to here" marks.
// only inside a folder, series or author, where the order means something; at the top, or for a comic that
// is not on this shelf but below it, there is nothing to count up to
export function upTo(comics: ComicSummary[], browse: Browse, path: string, id: string): ComicSummary[] {
  if (!path || browse === "all") return [];
  const ordered = shelf(comics, browse, path).comics;
  const at = ordered.findIndex((comic) => comic.id === id);
  return at < 0 ? [] : ordered.slice(0, at + 1);
}

// where a comic opens from its card: one read to its end that has since gained pages on its first new page,
// anything else where it was left
export function openingPage(comic: ComicSummary): number | null {
  return comic.new > 0 && comic.position !== null && comic.unread <= comic.new ? comic.position + 1 : null;
}

const readThrough = (comic: ComicSummary) => comic.position !== null && comic.unread <= 0;

// something to read, picked at random from what is here, for when choosing is the hard part. a series is
// one pick, opened at its first part not read through counted from its start - not the one after the
// furthest read, since a series caught up on its latest part before its first was ever read still has the
// first to read. each folder below here has the same chance, and only then a comic or series inside it, so
// a folder of forty one-shots does not crowd out everything else; a comic sitting here is a folder of its
// own. null when everything here is read.
// started keeps to what has a place kept - a series once any part has - each as likely as the next: what
// is already being read is a short list, and one comic in a folder of ten being read is no less wanted than
// one alone. recent is what was picked lately, newest first, passed over while anything else is left, so
// the same pick does not come straight back: as many of the newest as leave one other to pick
export function randomPick(comics: ComicSummary[], browse: Browse, path: string, random: () => number = Math.random,
                           { started = false, recent = [] }: { started?: boolean; recent?: string[] } = {},
                           ): { id: string; at: number | null } | null {
  const within = shelf(comics, browse, path).within;
  // each with all the comics it stands for, a series all its parts: a series picked lately is still the
  // same pick when the part it opens at has moved on since
  const units: { comic: ComicSummary; all: ComicSummary[] }[] = within
    .filter((comic) => comic.series === null && comic.pages > 0 && !readThrough(comic) && (!started || comic.position !== null))
    .map((comic) => ({ comic, all: [comic] }));
  for (const list of groupedBy(within.filter((comic) => comic.series !== null), (comic) => `${comic.place}\n${comic.series}`).values()) {
    const first = list.sort(compareComics).find((comic) => comic.pages > 0 && !readThrough(comic));
    if (first && (!started || list.some((comic) => comic.position !== null))) units.push({ comic: first, all: list });
  }
  let left = units;
  for (const id of recent) {
    const without = left.filter((unit) => !unit.all.some((comic) => comic.id === id));
    if (!without.length) break;
    left = without;
  }
  // a folder only means something below where the folders are being browsed; by series or author, the
  // library's own top folders
  const base = browse === "folder" ? path : "";
  const buckets = groupedBy(left.map((unit) => unit.comic), (comic) => {
    if (started) return `#${comic.id}`;
    const rest = !base ? comic.place : comic.place === base ? "" : comic.place.slice(base.length + 1);
    const top = rest.split("/")[0];
    return top ? `/${top}` : `#${comic.id}`;
  });
  // in a fixed order, so the same draw picks the same thing whatever order the library arrived in
  const choices = [...buckets].sort(([a], [b]) => collator.compare(a, b)).map(([, list]) => list.sort(compareComics));
  if (!choices.length) return null;
  const draw = <T>(list: T[]) => list[Math.min(Math.floor(random() * list.length), list.length - 1)];
  const comic = draw(draw(choices));
  return { id: comic.id, at: openingPage(comic) };
}

// the picks remembered for passing over, enough that a run of presses shows something new each time,
// few enough that a short list is soon back round
export const RECENT_PICKS = 5;

export function rememberPick(recent: string[], id: string): string[] {
  return [id, ...recent.filter((each) => each !== id)].slice(0, RECENT_PICKS);
}

// where a comic is found, however the library is laid out: the path its folder, series or author opens at
export function pathOf(comic: Pick<ComicSummary, "place" | "series" | "author">, browse: Browse): string {
  if (browse === "folder") return comic.place;
  if (browse === "series") return comic.series ?? "";
  return browse === "author" ? comic.author ?? UNKNOWN : "";
}

// what a path is called, for the heading
export function pathLabel(browse: Browse, path: string): string {
  if (!path) return "Comics";
  if (browse === "author" && path === UNKNOWN) return "Unknown author";
  return browse === "folder" ? path.split("/").pop()! : path;
}

export function matches(comic: ComicSummary, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [comic.title, comic.name, comic.series, comic.author, comic.place].join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

// a comic's own place in the library as a path, the way a folder is named in the address: the folder it is
// shown in, then its own name. a hidden path hides this one, and everything under it
export function comicPath(comic: Pick<ComicSummary, "place" | "name">): string {
  return comic.place ? `${comic.place}/${comic.name}` : comic.name;
}

// what hiding a comic from its menu puts on the list. a chapter of a comic, or a comic cut into chapters, is
// one of several archives that read as one, so hiding any of them takes the whole folder they sit in: hiding
// one chapter and leaving the rest on the shelf would only be a gap. anything else is hidden by its own path
export function hideTarget(comic: Pick<ComicSummary, "place" | "name" | "kind" | "parent">): string {
  return comic.place && (comic.parent || comic.kind === "chapters") ? comic.place : comicPath(comic);
}

// whether a comic is at a hidden path or under one: "Adult" hides everything in that folder, "Webcomics/Oglaf"
// one comic's folder. whole names only, so hiding "Webcomics/Oglaf" never takes "Webcomics/Oglaf Extras"
export function pathHidden(path: string, hidden: string[]): boolean {
  return hidden.some((each) => path === each || path.startsWith(`${each}/`));
}

export function isHidden(comic: Pick<ComicSummary, "place" | "name">, hidden: string[]): boolean {
  return pathHidden(comicPath(comic), hidden);
}

// the library without what is hidden, or the very same list where nothing is, so what was worked out from it
// need not be worked out again
export function withoutHidden(comics: ComicSummary[], hidden: string[]): ComicSummary[] {
  return hidden.length ? comics.filter((comic) => !isHidden(comic, hidden)) : comics;
}

// where the shelves go up to: a folder's parent folder, and from a series or an author the top - a series
// named with a slash in it is still one series, never a folder inside another. null at the top already
export function upFrom(browse: Browse, path: string): string | null {
  if (!path) return null;
  return browse === "folder" ? path.split("/").slice(0, -1).join("/") : "";
}

// moving about the shelves by key: the arrows by what is on screen, so down is the card under this one
// whichever shelf it is on; page up and down, or shift with an arrow, by shelf - as [ goes in a comic, to
// the start of this shelf, and from there the shelf before
export type ShelfMove = "left" | "right" | "up" | "down" | "shelfStart" | "nextShelf" | "first" | "last";
export function shelfMove(key: string, shift: boolean): ShelfMove | null {
  switch (key) {
    case "ArrowLeft": return "left";
    case "ArrowRight": return "right";
    case "ArrowUp": return shift ? "shelfStart" : "up";
    case "ArrowDown": return shift ? "nextShelf" : "down";
    case "PageUp": return "shelfStart";
    case "PageDown": return "nextShelf";
    case "Home": return "first";
    case "End": return "last";
    default: return null;
  }
}

// a card where it is drawn, in the order the page has them, and which shelf it is on
export interface Spot { x: number; y: number; w: number; h: number; shelf: number }

// the card a move lands on, or the one it is on when there is nowhere further. with none chosen yet, any
// move starts at the first card - the last for end - so the first key pressed only shows where you are.
// left and right go by the page's order, on round the end of a row to the next; up and down to the nearest
// row above or below - its top the nearest, since covers in a row line up at the top though their titles
// differ - and in it the card most nearly over or under this one
export function moveTo(spots: Spot[], from: number | null, move: ShelfMove): number | null {
  if (!spots.length) return null;
  const last = spots.length - 1;
  if (from === null || from < 0 || from > last) return move === "last" ? last : 0;
  const here = spots[from];
  switch (move) {
    case "first": return 0;
    case "last": return last;
    case "left": return Math.max(from - 1, 0);
    case "right": return Math.min(from + 1, last);
    case "shelfStart": {
      const start = spots.findIndex((spot) => spot.shelf === here.shelf);
      if (start !== from) return start;
      if (start === 0) return from;
      return spots.findIndex((spot) => spot.shelf === spots[start - 1].shelf);
    }
    case "nextShelf": {
      const after = spots.findIndex((spot, at) => at > from && spot.shelf !== here.shelf);
      return after < 0 ? from : after;
    }
    case "up": case "down": {
      const down = move === "down";
      // a row is the cards whose tops sit within half a card of each other
      const beyond = spots.map((spot, at) => ({ spot, at }))
        .filter(({ spot }) => down ? spot.y > here.y + here.h / 2 : spot.y < here.y - here.h / 2);
      if (!beyond.length) return from;
      const rowTop = down ? Math.min(...beyond.map(({ spot }) => spot.y)) : Math.max(...beyond.map(({ spot }) => spot.y));
      const row = beyond.filter(({ spot }) => Math.abs(spot.y - rowTop) < here.h / 2);
      const middle = here.x + here.w / 2;
      const off = (spot: Spot) => Math.abs(spot.x + spot.w / 2 - middle);
      return row.reduce((best, each) => off(each.spot) < off(best.spot) ? each : best).at;
    }
  }
}

// crossing between the bar at the top and the shelves: ↑ from the top row of covers lands on what in the
// bar's bottom row is most nearly over the card, ↓ from the bar on the cover in the top row most nearly
// under it. the bar is rows too, since on a narrow screen the crumbs take a row of their own above the rest
export function nearestInRow(spots: Spot[], edge: "top" | "bottom", x: number): number | null {
  if (!spots.length) return null;
  const tops = spots.map((spot) => spot.y);
  const rowTop = edge === "top" ? Math.min(...tops) : Math.max(...tops);
  const row = spots.map((spot, at) => ({ spot, at })).filter(({ spot }) => Math.abs(spot.y - rowTop) <= spot.h / 2);
  const off = (spot: Spot) => Math.abs(spot.x + spot.w / 2 - x);
  return row.reduce((best, each) => off(each.spot) < off(best.spot) ? each : best).at;
}
