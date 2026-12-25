// the library: what is being read at the top, then the library laid out by folder, series or author. the
// place being looked at is in the address, so the back button goes back up and a folder can be bookmarked
import { api, type ComicSummary, type Fit, type GroupCovers } from "./api";
import { openComicInfoDialog } from "./comicinfodialog";
import { openCoverDialog, type CoverTarget } from "./coverdialog";
import { el, esc, fitClass, keyFocus, refusal } from "./dom";
import { dialogOpen, helpKey, openHelp } from "./helpdialog";
import { cleanLibrary, type LibrarySettings, libraryDefaults, openLibrarySettings } from "./librarysettings";
import { BROWSE_LABELS, type Browse, editableTogether, type Group, grewBy, hideTarget, isHidden, matches, moveTo, nearestInRow,
  nextIssues, openingPage, pathHidden, pathLabel, randomPick, readShare, rememberPick, reading, recentlyUpdated, shelf, shelfMove,
  type Spot, upFrom, upTo, withoutHidden } from "./shelves";

// each name encoded alone and joined with real slashes, so a folder's address reads as its path. the whole
// rest of the address is decoded as one, so this comes back the same - a series named with a slash in it
// too - and an address saved when the slashes were %2F still opens
export function browseHash(browse: Browse, path = ""): string {
  return path ? `#/browse/${browse}/${path.split("/").map(encodeURIComponent).join("/")}` : `#/browse/${browse}`;
}

const REMEMBERED = "reader.browse";
// how long the search box waits after a letter before drawing what is found, in milliseconds: short enough to
// feel at once, long enough that a word typed at speed is drawn once rather than at every letter
const TYPING_PAUSE = 150;

// how the library was last laid out on this device; only a convenience, so a browser that will not keep
// it just starts from folders
export function rememberedBrowse(): Browse {
  try {
    const saved = localStorage.getItem(REMEMBERED);
    if (saved === "folder" || saved === "series" || saved === "author" || saved === "all") return saved;
  } catch { /* storage refused: folders it is */ }
  return "folder";
}

function remember(browse: Browse) {
  try { localStorage.setItem(REMEMBERED, browse); } catch { /* nothing to keep it in */ }
}

// what Random picked lately on this device, newest first, kept past a reload: Random is often pressed again
// straight after Back, when what was just put down is the last thing wanted
const PICKED = "reader.randomPicks";

function recentPicks(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PICKED) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}

function keepPick(id: string) {
  try { localStorage.setItem(PICKED, JSON.stringify(rememberPick(recentPicks(), id))); } catch { /* not kept: no harm */ }
}

let cached: ComicSummary[] | null = null;
let cachedCovers: GroupCovers = {};
let cachedSettings: LibrarySettings = libraryDefaults;

// the card each place was left through by key - a comic opened, a folder gone into, or a folder gone up out
// of - by its address, so coming back there shows that card chosen again and the keys carry on from it.
// left by tap or click, nothing is kept: a highlight nobody asked for would only be in the way
const leftThrough = new Map<string, string>();

export async function openLibrary(root: HTMLElement, browse: Browse, path: string,
                                  open: (id: string, at: number | null, trial?: boolean) => void): Promise<() => void> {
  remember(browse);
  root.innerHTML = "";
  const page = el("div", "library");
  page.innerHTML = `
    <header class="library-bar">
      <nav class="crumbs"></nav>
      <input type="search" placeholder="Find a comic" aria-label="Find a comic">
      <select aria-label="Arrange by">${(Object.keys(BROWSE_LABELS) as Browse[]).map((each) =>
        `<option value="${each}"${each === browse ? " selected" : ""}>${BROWSE_LABELS[each]}</option>`).join("")}</select>
      <button data-act="random" title="Open something to read, picked at random from here">Random</button>
      <button data-act="scan" title="Look for new pages now">Refresh</button>
      <button data-act="settings" title="How the library's shelves are drawn" aria-label="Library settings">⚙</button>
      <button data-act="help" title="Keys and gestures (?)" aria-label="Keys and gestures">?</button>
    </header>
    <main></main>
    <div class="toast hidden"></div>`;
  root.append(page);
  const main = page.querySelector("main")!;
  const search = page.querySelector<HTMLInputElement>('input[type="search"]')!;
  const arrange = page.querySelector<HTMLSelectElement>("select")!;
  const bar = page.querySelector<HTMLElement>(".library-bar")!;
  const randomButton = page.querySelector<HTMLButtonElement>('[data-act="random"]')!;
  const scanButton = page.querySelector<HTMLButtonElement>('[data-act="scan"]')!;
  // everything the server listed, and what the shelves are drawn from: the same without what is hidden, unless
  // the hidden are to be shown. every shelf, the search, Recently updated and Random read `comics`, so a
  // hidden comic is left off them all by this one list
  let everything: ComicSummary[] = cached ?? [];
  let covers: GroupCovers = cachedCovers;
  let settings: LibrarySettings = cachedSettings;
  let comics: ComicSummary[] = [];
  const refilter = () => { comics = settings.showHidden ? everything : withoutHidden(everything, settings.hidden); };
  refilter();

  async function reload() {
    const found = await api.library();
    everything = cached = found.comics;
    covers = cachedCovers = found.covers ?? {};
    settings = cachedSettings = cleanLibrary(found.settings);
    refilter();
  }

  // the hidden list kept on the server, and the shelves drawn again from the answer by the menu's marks
  async function setHidden(hidden: string[]) {
    settings = cachedSettings = cleanLibrary({ ...settings, hidden });
    await api.saveLibrarySettings(settings);
  }

  const toast = page.querySelector<HTMLElement>(".toast")!;
  let toastTimer: number | undefined;
  function notify(text: string) {
    toast.textContent = text;
    toast.classList.remove("hidden");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.add("hidden"), 2600);
  }

  // what a folder, series or author is the cover of: its own name for one, as the server keys them
  const targetOf = (group: Group) => `${browse}:${group.key}`;

  // the cover dialog; whatever it changed, the library is drawn again from the server once it closes
  function editCover(cover: CoverTarget) {
    openCoverDialog(cover, async () => {
      await reload();
      draw();
    });
  }

  // what a folder, series or author's tile shows: its own cover, or its first comic's, and how it fits
  function tileCover(group: Group): { src: string; fit: Fit } {
    const first = group.comics.find((comic) => comic.cover) ?? group.comics[0];
    const own = covers[targetOf(group)];
    return {
      src: own?.v ? api.groupCoverUrl(targetOf(group), own.v) : api.coverUrl(first.id, first.cover),
      fit: own?.fit ?? "fill",
    };
  }

  // the next issues of series read to their ends, which count as new pages though never opened. worked out
  // again only for a fresh answer from the server, never for a letter typed in the search box: it sorts every
  // series in the library, and the answer cannot change until the library does
  let next = new Set<string>();
  let nextOf: ComicSummary[] | null = null;
  // a search waiting for the typing to pause; any drawing meanwhile draws it already
  let typingTimer: number | undefined;

  function card(comic: ComicSummary, away = true, growth = false): string {
    const badge = comic.new > 0 && comic.position !== null ? `<span class="badge new">${comic.new} new</span>`
      : next.has(comic.id) ? `<span class="badge new">${comic.pages} new</span>`
      : comic.position !== null && comic.unread > 0 ? `<span class="badge">${comic.unread} left</span>`
      : comic.ended && comic.position !== null && comic.unread <= 0 ? '<span class="badge done">Ended</span>' : "";
    const read = comic.position === null ? 0 : Math.round(((comic.position + 1) / Math.max(comic.pages, 1)) * 100);
    // under the title, whichever says most: which issue of which series, or who made it
    const issue = comic.series && comic.series !== comic.title
      ? `${comic.series}${comic.number ? ` #${comic.number}` : ""}` : comic.number ? `#${comic.number}` : "";
    // away from its own folder - in what is being read, a search, a series - a comic says which folder it is
    // from, since a shelf of archives named "Ch.01", "Ch.02" says nothing about which comic they are
    const folder = away && comic.place ? comic.place.split("/").pop()! : "";
    // shown only while the hidden are shown, which is when it is worth knowing which ones they are
    const hiddenNote = settings.showHidden && isHidden(comic, settings.hidden) ? "Hidden" : "";
    const under = [hiddenNote, issue || folder || comic.author, `${comic.pages} pages`].filter(Boolean).join(" · ");
    // under "recently updated", what it gained and when goes in the corner the ⋯ leaves free below, as "new
    // pages" says its count in a corner: it once took the line under the title, and with it the folder
    const gained = growth ? grewBy(comic.added, comic.grew, Date.now() / 1000) : null;
    const grown = gained ? `<span class="badge new left" title="${esc(gained.long)}">${esc(gained.short)}</span>` : "";
    return `<a class="card" href="#/read/${comic.id}" data-id="${comic.id}" title="${esc(comic.name)}">
      <div class="cover"><img loading="lazy" alt="" class="${fitClass(comic.coverFit)}" src="${api.coverUrl(comic.id, comic.cover)}">${badge}${grown}
        <button class="card-menu" type="button" aria-label="More for ${esc(comic.title)}" data-menu="${comic.id}">⋯</button></div>
      <div class="bar"><div style="width:${read}%"></div></div>
      <div class="name">${esc(comic.title)}</div>
      <div class="meta">${esc(under)}</div>
    </a>`;
  }

  function tile(group: Group): string {
    // a folder, a series or an author: its own cover where it has one, or the cover of the first comic in it,
    // stacked, with how many there are and how many have pages waiting
    const shown = tileCover(group);
    const waiting = group.comics.filter((comic) => (comic.new > 0 && comic.position !== null) || next.has(comic.id)).length;
    return `<a class="card group" href="${browseHash(browse, group.key)}">
      <div class="cover stack"><div class="clip"><img loading="lazy" alt="" class="${fitClass(shown.fit)}" src="${shown.src}"></div>
        <span class="badge count">${group.comics.length}</span>${waiting ? `<span class="badge new left">${waiting} updated</span>` : ""}
        <button class="card-menu" type="button" aria-label="More for ${esc(group.label)}" data-group="${esc(group.key)}">⋯</button></div>
      <div class="bar"><div style="width:${readShare(group.comics)}%"></div></div>
      <div class="name">${esc(group.label)}</div>
      <div class="meta">${browse === "folder" ? "Folder" : browse === "series" ? "Series" : "Author"}${
        browse === "folder" && settings.showHidden && pathHidden(group.key, settings.hidden) ? " · Hidden" : ""}</div>
    </a>`;
  }

  function section(title: string, body: string, count: number): string {
    return body ? `<section><h2>${title} <span>${count}</span></h2><div class="grid">${body}</div></section>` : "";
  }

  function crumbs() {
    const nav = page.querySelector(".crumbs")!;
    const parts: string[] = [`<a href="${browseHash(browse)}">Comics</a>`];
    if (path && browse === "folder") {
      const segments = path.split("/");
      segments.forEach((segment, at) => {
        parts.push(`<a href="${browseHash(browse, segments.slice(0, at + 1).join("/"))}">${esc(segment)}</a>`);
      });
    } else if (path) {
      parts.push(`<span>${esc(pathLabel(browse, path))}</span>`);
    }
    nav.innerHTML = parts.join('<span class="sep">›</span>');
  }

  // the card chosen by key is the one with the focus, so enter opens it as a tap would, and the browser shows
  // it ringed only when it was reached by key. on the ⋯ of a card counts as on the card
  const cards = () => [...main.querySelectorAll<HTMLAnchorElement>("a.card")];
  const chosen = () => (document.activeElement as HTMLElement | null)?.closest<HTMLAnchorElement>("a.card") ?? null;
  const address = browseHash(browse, path);

  // chosen, and brought into view below the bar that stays at the top, which a card scrolled up to the top
  // of the window would be under
  function choose(card: HTMLAnchorElement) {
    keyFocus(card);
    const box = card.getBoundingClientRect();
    const top = bar.getBoundingClientRect().bottom + 8;
    if (box.top < top) window.scrollBy(0, box.top - top);
    else if (box.bottom > window.innerHeight - 8) window.scrollBy(0, box.bottom - window.innerHeight + 8);
  }

  // the card chosen last, however the choice was let go - a click elsewhere on the page, esc, the window
  // left - so the first arrow after shows it chosen again, as the first key always only shows where you are,
  // rather than starting over from the top. kept as the card itself, and by its address for when the shelves
  // have been drawn again since
  let last: { card: HTMLAnchorElement; href: string | null } | null = null;
  main.addEventListener("focusin", (event) => {
    const card = (event.target as HTMLElement).closest<HTMLAnchorElement>("a.card");
    if (card) last = { card, href: card.getAttribute("href") };
  });
  function lastChosen(list: HTMLAnchorElement[]): HTMLAnchorElement | undefined {
    if (!last) return undefined;
    return last.card.isConnected ? last.card : list.find((each) => each.getAttribute("href") === last!.href);
  }

  // the browser would give the focus back on coming back to the window, and ring the card, since a key was
  // the last thing pressed - then a click to come back takes the ring away again a frame later, a flash. so
  // the focus is let go on leaving, and the first arrow back chooses the card again
  const leaving = (event: FocusEvent) => {
    if (event.target === window && chosen()) (document.activeElement as HTMLElement).blur();
  };

  // cards, or what is in the bar, where each is drawn; what is in the bar is on no shelf
  function spots(list: HTMLElement[]): Spot[] {
    const shelves = [...main.querySelectorAll("section")];
    return list.map((item) => {
      const box = item.getBoundingClientRect();
      const section = item.closest("section");
      return { x: box.left, y: box.top, w: box.width, h: box.height, shelf: section ? shelves.indexOf(section) : -1 };
    });
  }

  // what in the bar the arrows go along, in the page's order: the crumbs, the search, the arrangement and the
  // buttons. a button busy - Refresh while it looks - is passed over
  const barItems = () => [...bar.querySelectorAll<HTMLElement>(".crumbs a, input, select, button")]
    .filter((item) => !(item as HTMLButtonElement).disabled);
  const barItem = () => barItems().find((item) => item === document.activeElement) ?? null;

  // ↑ from the top row of covers: up into the bar, to what is most nearly over the card
  function intoBar(card: HTMLAnchorElement) {
    const items = barItems();
    const box = card.getBoundingClientRect();
    const over = nearestInRow(spots(items), "bottom", box.left + box.width / 2);
    if (over !== null) keyFocus(items[over]);
  }

  // the bar by key: ← → along it, ↑ ↓ between its rows when the crumbs have one of their own, and ↓ from its
  // bottom row down to the cover under. the search box keeps ← → for its text until the caret is at that
  // end of it. the arrangement keeps none of its arrows, which would change it and with it the page; enter
  // or space opens it. true when the key was the bar's
  function barKeys(event: KeyboardEvent, item: HTMLElement): boolean {
    if (event.shiftKey) return false;
    const move = event.key === "ArrowLeft" ? "left" : event.key === "ArrowRight" ? "right"
      : event.key === "ArrowUp" ? "up" : event.key === "ArrowDown" ? "down" : null;
    if (!move) return false;
    if (item === search) {
      const start = search.selectionStart ?? 0;
      const end = search.selectionEnd ?? 0;
      if (move === "left" && end !== 0) return false;
      if (move === "right" && start !== search.value.length) return false;
    }
    event.preventDefault();
    const items = barItems();
    const at = items.indexOf(item);
    const laid = spots(items);
    const to = moveTo(laid, at, move);
    if (move === "down" && to === at) {
      const list = cards();
      const under = nearestInRow(spots(list), "top", laid[at].x + laid[at].w / 2);
      if (under !== null) choose(list[under]);
    } else if (to !== null && to !== at) {
      keyFocus(items[to]);
    }
    return true;
  }

  // the library is drawn again whole - the fresh answer after the one kept, a comic marked read - and the
  // card chosen stays chosen through it: the same one on the same shelf, since a comic can be on two. coming
  // back to a place left by key, the card it was left through
  function draw() {
    window.clearTimeout(typingTimer);
    const was = chosen();
    const keep = was ? { href: was.getAttribute("href"), shelf: [...main.querySelectorAll("section")].indexOf(was.closest("section")!),
                         ringed: was.matches(":focus-visible") } : null;
    fill();
    const list = cards();
    if (keep) {
      const shelves = [...main.querySelectorAll("section")];
      const same = list.filter((card) => card.getAttribute("href") === keep.href);
      const back = same.find((card) => shelves.indexOf(card.closest("section")!) === keep.shelf) ?? same[0];
      // ringed again only if it was: a card a click left the focus on stays as quiet as it was
      if (back && keep.ringed) keyFocus(back);
      else back?.focus({ preventScroll: true });
      return;
    }
    const left = leftThrough.get(address);
    const back = left === undefined ? undefined : list.find((card) => card.getAttribute("href") === left);
    if (back) {
      leftThrough.delete(address);
      choose(back);
    }
  }

  function fill() {
    crumbs();
    if (nextOf !== comics) {
      next = nextIssues(comics);
      nextOf = comics;
    }
    const query = search.value.trim();
    if (!comics.length && everything.length) {
      main.innerHTML = '<p class="empty">Everything is hidden. <i>Show the hidden comics</i> in the library settings (⚙) brings them back.</p>';
      return;
    }
    if (!comics.length) {
      main.innerHTML = '<p class="empty">No comics yet. The library is looked over every few minutes; Refresh looks now.</p>';
      return;
    }
    if (query) {
      const found = shelf(comics.filter((comic) => matches(comic, query)), "all", "").comics;
      main.innerHTML = section("Found", found.map((comic) => card(comic)).join(""), found.length) || '<p class="empty">Nothing by that name.</p>';
      return;
    }
    const here = shelf(comics, browse, path);
    if (path && !here.within.length) {
      main.innerHTML = `<p class="empty">Nothing here any more. <a href="${browseHash(browse)}">Back to the top</a></p>`;
      return;
    }
    // what is being read comes first, wherever you are: at the top for the whole library, and inside a
    // folder, series or author for what is being read there
    const now = reading(here.within);
    const recent = recentlyUpdated(here.within, Date.now() / 1000, now.updated, settings);
    const groupsTitle = browse === "folder" ? "Folders" : browse === "series" ? "Series" : "Authors";
    main.innerHTML = section("New pages", now.updated.map((comic) => card(comic)).join(""), now.updated.length)
      + section("Continue reading", now.reading.map((comic) => card(comic)).join(""), now.reading.length)
      + section("Recently updated", recent.map((comic) => card(comic, true, true)).join(""), recent.length)
      + section(groupsTitle, here.groups.map(tile).join(""), here.groups.length)
      + section(browse === "all" ? "Every comic" : "Comics",
                here.comics.map((comic) => card(comic, browse !== "folder")).join(""), here.comics.length);
  }

  // what can be done to a comic besides reading it on: from the start, or marked read or unread, and to a
  // folder or series, all of it marked at once. done from here rather than inside the reader, which keeps
  // saving its place as it is read. a choice that marks anything draws the library again from the server
  type Choice = [label: string, act: () => Promise<unknown> | void, marks: boolean];
  let popup: HTMLElement | null = null;
  // the card a menu opened by key belongs to, chosen again when it closes, so the keys carry on from there
  let menuCard: HTMLAnchorElement | null = null;
  function closeMenu() {
    popup?.remove();
    popup = null;
    if (menuCard) keyFocus(menuCard);
    menuCard = null;
  }

  function comicChoices(comic: ComicSummary): Choice[] {
    const choices: Choice[] = [
      ["Read from the start", () => open(comic.id, 0), false],
      ["Mark as read", () => api.saveProgress(comic.id, Math.max(comic.pages - 1, 0)), true],
    ];
    // inside a folder or series, everything before this one too - catching up on a comic started elsewhere.
    // never offered from a search, where the order on screen is not the shelf's
    const before = search.value.trim() ? [] : upTo(comics, browse, path, comic.id);
    if (before.length > 1) choices.push(["Mark as read up to here", () => api.markMany(before.map((each) => each.id), true), true]);
    if (comic.position !== null) choices.push(["Mark as unread", () => api.forgetProgress(comic.id), true]);
    choices.push(["About this comic", () => { location.hash = `#/info/${comic.id}`; }, false]);
    choices.push(["Edit ComicInfo…", () => { location.hash = `#/info/${comic.id}/edit`; }, false]);
    // a chapter archive is one of several that are one comic: all of them changed at once
    const chapters = comic.parent ? comics.filter((each) => each.parent === comic.parent) : [];
    if (chapters.length > 1) {
      choices.push(["Edit ComicInfo for the whole series…", () => editInfo(comic.series || comic.name,
                                                                           chapters.map((each) => each.id)), false]);
    }
    choices.push(["Edit cover…", () => editCover({ target: `comic:${comic.id}`, label: comic.title, comicId: comic.id,
                                                   pages: comic.pages, fallback: api.coverUrl(comic.id, comic.cover) }), false]);
    choices.push(hideChoice(hideTarget(comic), comic.parent || comic.kind === "chapters" ? "this whole comic" : "this comic"));
    return choices;
  }

  // hide from every shelf, the search and Random - or, once the hidden are shown, put back. where something is
  // hidden by a folder above it, the folder's own menu or the list in the settings puts it back, not this one
  function hideChoice(target: string, what: string): Choice {
    return settings.hidden.includes(target)
      ? [`Stop hiding ${what}`, () => setHidden(settings.hidden.filter((each) => each !== target)), true]
      : [`Hide ${what} from the shelves`, () => setHidden([...settings.hidden, target]), true];
  }

  // a folder or series's ComicInfo, every comic in it at once; the library drawn again if anything was written
  function editInfo(label: string, ids: string[]) {
    openComicInfoDialog({ label, ids }, async () => {
      await reload();
      draw();
    });
  }

  function groupChoices(group: Group): Choice[] {
    const ids = group.comics.map((each) => each.id);
    const choices: Choice[] = [["Mark all as read", () => api.markMany(ids, true), true]];
    if (group.comics.some((each) => each.position !== null)) {
      choices.push(["Mark all as unread", () => api.markMany(ids, false), true]);
    }
    if (editableTogether(browse, group)) {
      choices.push(["Edit ComicInfo for all…", () => editInfo(group.label, ids), false]);
    }
    choices.push(["Edit cover…", () => editCover({ target: targetOf(group), label: group.label, fallback: tileCover(group).src }),
                  false]);
    // by folder only: a series or an author is not a place in the library, so there is no path to hide it by
    if (browse === "folder" && group.key) choices.push(hideChoice(group.key, "this folder"));
    return choices;
  }

  function openMenu(button: HTMLElement, choices: Choice[], byKey: boolean) {
    closeMenu();
    popup = el("div", "card-pop");
    popup.setAttribute("role", "menu");
    for (const [label, act, marks] of choices) {
      const choice = el("button");
      choice.textContent = label;
      choice.onclick = async (event) => {
        event.stopPropagation();
        closeMenu();
        try {
          await act();
        } catch (error) {
          notify(refusal(error));
          return;
        }
        if (marks) {
          await reload();
          draw();
        }
      };
      popup.append(choice);
    }
    const box = button.getBoundingClientRect();
    popup.style.left = `${Math.min(box.left + window.scrollX, window.innerWidth - 200)}px`;
    popup.style.top = `${box.bottom + window.scrollY + 4}px`;
    document.body.append(popup);
    if (byKey) {
      menuCard = button.closest<HTMLAnchorElement>("a.card");
      const first = popup.querySelector("button");
      if (first) keyFocus(first);
    }
  }

  // the ⋯ of a card, opened by a tap on it or by key
  function menuOf(more: HTMLElement, byKey: boolean) {
    const comic = more.dataset.menu ? comics.find((each) => each.id === more.dataset.menu) : undefined;
    const group = more.dataset.group !== undefined
      ? shelf(comics, browse, path).groups.find((each) => each.key === more.dataset.group) : undefined;
    if (comic) openMenu(more, comicChoices(comic), byKey);
    else if (group) openMenu(more, groupChoices(group), byKey);
  }

  // a menu open takes the arrows for its own choices, and esc closes it
  function menuKeys(event: KeyboardEvent, menu: HTMLElement) {
    const choices = [...menu.querySelectorAll<HTMLButtonElement>("button")];
    const at = choices.indexOf(document.activeElement as HTMLButtonElement);
    const to = event.key === "ArrowDown" ? (at + 1) % choices.length
      : event.key === "ArrowUp" ? (at <= 0 ? choices.length : at) - 1
      : event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1 : null;
    if (to !== null) {
      event.preventDefault();
      keyFocus(choices[to]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeMenu();
    }
  }

  const keys = (event: KeyboardEvent) => {
    if (dialogOpen() || event.ctrlKey || event.metaKey || event.altKey) return;
    if (popup) {
      menuKeys(event, popup);
      return;
    }
    const inBar = barItem();
    if (inBar && barKeys(event, inBar)) return;
    const typing = (event.target as HTMLElement).closest?.("input, select, textarea");
    if (typing) {
      // from the search box, esc puts the shelves back as they were; down to what was found is the bar's
      if (typing !== search) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (search.value) {
          search.value = "";
          draw();
        }
        search.blur();
      }
      return;
    }
    if (helpKey(event)) {
      event.preventDefault();
      openHelp("library");
      return;
    }
    const card = chosen();
    const letter = event.key.toLowerCase();
    if (event.key === "/") {
      event.preventDefault();
      search.focus();
      search.select();
    } else if (letter === "r") {
      // the bar's buttons pressed by key, doing just what a click does
      event.preventDefault();
      randomButton.click();
    } else if (letter === "u") {
      event.preventDefault();
      if (!scanButton.disabled) scanButton.click();
    } else if (event.key === "Escape") {
      (card ?? inBar)?.blur();
    } else if (event.key === "Backspace") {
      const up = upFrom(browse, path);
      if (up === null) return;
      event.preventDefault();
      // the folder gone up out of is its tile up there, chosen when it is drawn
      leftThrough.set(browseHash(browse, up), address);
      location.hash = browseHash(browse, up);
    } else if (event.key === "m" || event.key === "ContextMenu") {
      const more = card?.querySelector<HTMLElement>(".card-menu");
      if (!more) return;
      event.preventDefault();
      menuOf(more, true);
    } else {
      const move = shelfMove(event.key, event.shiftKey);
      const list = cards();
      if (!move || !list.length) return;
      event.preventDefault();
      const left = card || move === "first" || move === "last" ? undefined : lastChosen(list);
      if (left) {
        choose(left);
        return;
      }
      const to = moveTo(spots(list), card ? list.indexOf(card) : null, move);
      // nothing above the top row but the bar
      if (card && move === "up" && to === list.indexOf(card)) intoBar(card);
      else if (to !== null) choose(list[to]);
    }
  };
  document.addEventListener("click", closeMenu);
  window.addEventListener("keydown", keys);
  window.addEventListener("blur", leaving);

  main.addEventListener("click", (event) => {
    const more = (event.target as HTMLElement).closest<HTMLElement>(".card-menu");
    if (more) {
      event.preventDefault();
      event.stopPropagation();
      // enter on a ⋯ reached by tab is a click with no pointer behind it
      menuOf(more, event.detail === 0);
      return;
    }
    // a card opened by enter rather than a pointer: kept as the way back in to this place
    const any = (event.target as HTMLElement).closest<HTMLAnchorElement>("a.card");
    if (any && event.detail === 0) leftThrough.set(address, any.getAttribute("href")!);
    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a.card[data-id]");
    if (!link) return;
    event.preventDefault();
    const comic = comics.find((each) => each.id === link.dataset.id);
    // a comic that has gained pages since it was read through opens on its first new page
    open(link.dataset.id!, comic ? openingPage(comic) : null);
  });
  // what is found is drawn once the typing pauses, not at every letter: the first letter or two match nearly
  // every comic, and drawing a card for each of them again at each key made the typing itself lag. a box
  // emptied puts the shelves back at once
  search.addEventListener("input", () => {
    window.clearTimeout(typingTimer);
    if (!search.value.trim()) draw();
    else typingTimer = window.setTimeout(draw, TYPING_PAUSE);
  });
  // opened as a trial: the reader keeps its place only once it is really being read
  randomButton.onclick = () => {
    const picked = randomPick(comics, browse, path, Math.random, { started: settings.randomStarted, recent: recentPicks() });
    if (picked) {
      keepPick(picked.id);
      open(picked.id, picked.at, true);
    } else if (!comics.length) notify("No comics yet");
    else notify(settings.randomStarted ? "Nothing started here is left to read" : "Everything here is read");
  };
  arrange.addEventListener("change", () => { location.hash = browseHash(arrange.value as Browse); });
  // drawn again as each setting changes, so what it does is seen behind the dialog
  page.querySelector<HTMLButtonElement>('[data-act="settings"]')!.onclick = () => openLibrarySettings(settings, (changed) => {
    settings = cachedSettings = changed;
    refilter();
    draw();
  });
  page.querySelector<HTMLButtonElement>('[data-act="help"]')!.onclick = () => openHelp("library");
  scanButton.onclick = async (event) => {
    const button = event.target as HTMLButtonElement;
    button.disabled = true;
    button.textContent = "Looking…";
    try {
      await api.scan();
      await reload();
      draw();
    } finally {
      button.disabled = false;
      button.textContent = "Refresh";
    }
  };

  const done = () => {
    closeMenu();
    window.clearTimeout(toastTimer);
    window.clearTimeout(typingTimer);
    document.removeEventListener("click", closeMenu);
    window.removeEventListener("keydown", keys);
    window.removeEventListener("blur", leaving);
  };

  // the last answer is drawn at once, so going into a folder is instant, and replaced when the fresh one comes
  if (cached) draw();
  try {
    await reload();
  } catch (error) {
    if (!cached) main.innerHTML = `<p class="empty">Could not reach the reader: ${esc(String(error))}</p>`;
    return done;
  }
  draw();
  return done;
}
