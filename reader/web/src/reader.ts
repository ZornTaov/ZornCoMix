// a comic open for reading: the page or pages on screen, the ones either side already decoded so a turn is
// instant, and the menu a tap in the middle brings up. where the reader is up to goes to the server as it
// changes, by page rather than by number, so it survives the comic growing or being renumbered.
import { api, type Comic, type StandIn } from "./api";
import { attachGestures } from "./gestures";
import { bookmarkList, chapterOf, chapterTarget, enlarged, keyAction, type Bookmark, panRange, pinched, swipeTurns, tapAction, TRIAL_PAGES, trialKept, typedPage, videoKey, viewOf, views, wanted, type Zoom, ZOOM_MAX, zigzag } from "./layout";
import { Strip } from "./strip";
import { clean, merged, paddingKey, scopeOf, type Scope, type Settings, sidePadding } from "./settings";
import { coverMessage, el, esc, refusal } from "./dom";
import { dialogOpen, helpKey, openHelp } from "./helpdialog";
import { embedFor, flashAlone, seekVideo } from "./media";
import { closeGoto, openGoto } from "./gotodialog";
import { attachHold } from "./hold";
import { closePageMenu, inApp, openPageMenu, pageAtElement } from "./pagemenu";
import { sharpWidth, widthWanted } from "./smaller";

// pages kept beyond the ones on screen and the ones wanted next, for a turn back past "behind". a decoded page is
// width x height x 4 bytes, so a long page of a few thousand pixels is 20 MB or more, and a window that kept 24 of
// them (the old fixed count) grew a 2 GB laptop's web process to 700 MB and then died in the image decoder
const SPARE = 2;

export async function openReader(root: HTMLElement, id: string, startAt: number | null, leave: (from: Comic) => void,
                                 trial = false): Promise<() => void> {
  const [comic, global] = await Promise.all([api.comic(id), api.settings().catch(() => ({}))]);
  let own: Partial<Settings> = clean(comic.settings || {});
  let globalSettings: Partial<Settings> = clean(global);
  // a comic from elsewhere kept one archive per chapter is a series of one-chapter comics, so what is meant
  // for the whole of it has to be kept for its series, not for the chapter open. a series of one is just a
  // comic, as it is on the shelf - an archive this tool writes names itself its own series
  const inSeries = Boolean(comic.series && (comic.previous || comic.next));
  let seriesOwn: Partial<Settings> = inSeries ? clean(comic.seriesSettings || {}) : {};
  let settings = merged(globalSettings, own, seriesOwn);
  // a comic or series with settings of its own keeps changing those; otherwise a change is for every comic
  let scope: Scope = scopeOf(own, seriesOwn, inSeries);
  // where chapters start: what the archives bookmark, each a chapter's name on its first page as the scraper
  // writes one, so a spread never runs over from one chapter into the next
  const starts = comic.bookmarks.map((mark) => mark.start);
  // what the bookmarks menu lists, drawn by drawBookmarks. apart from starts: a page marked by the reader
  // breaks no spread and is no chapter to jump to
  let bookmarks: Bookmark[] = [];
  let shown = views(comic.pages, settings, starts);
  let view = viewOf(shown, clamp(startAt ?? comic.position, 0, comic.pages.length - 1));
  const images = new Map<number, HTMLImageElement>();
  let zoom: Zoom = { scale: 1, x: 0, y: 0 };
  let saveTimer: number | undefined;
  let lastSaved = "";
  // false once the comic has been marked unread from inside it
  let keepingPlace = true;
  // opened at random: nothing is saved until enough of it has been seen to say it is being read, so one put
  // straight down leaves no trace. every page on screen counts once, however often it is turned back to
  let trying = trial;
  const looked = new Set<number>();
  // how far down its page the reader was, for the first time a scrolled comic is shown
  let startPart = startAt === null ? comic.part || 0 : 0;

  root.innerHTML = "";
  const reader = el("div", "reader");
  const stage = el("div", "stage");
  const spread = el("div", "spread");
  stage.append(spread);
  const strip = el("div", "strip");
  const menu = el("div", "menu hidden");
  const sheet = el("div", "sheet hidden");
  const player = el("div", "player hidden");
  const toast = el("div", "toast hidden");
  reader.append(stage, strip, menu, sheet, player, toast);
  root.append(reader);

  function clamp(n: number, low: number, high: number) {
    return Math.max(low, Math.min(high, n));
  }

  function image(n: number): HTMLImageElement {
    // shown at its own size, a smaller copy would be shown smaller: that fit asks for the page as it is
    const url = api.pageUrl(comic.id, n, comic.pages[n].v, settings.fit === "original" ? 0 : undefined);
    let img = images.get(n);
    // by the address it was asked for, which a sharper copy standing in for it keeps
    if (!img || img.dataset.base !== url) {
      img = picture(n, url);
      img.dataset.base = url;
      // decoded ahead, not only fetched: a picture still being decoded when it is shown is the stutter a
      // turn should never have
      img.decode().catch(() => undefined);
      images.set(n, img);
    }
    return img;
  }

  function picture(n: number, url: string): HTMLImageElement {
    const img = new Image();
    img.decoding = "async";
    img.draggable = false;
    img.alt = `page ${n + 1}`;
    // which page it is, for the menu on it (pagemenu.ts)
    img.dataset.n = String(n);
    img.src = url;
    // its own size only known once it is here
    img.addEventListener("load", recheckEnlarged);
    return img;
  }

  // a smaller copy zoomed into is swapped for a sharper one, and back again once zoomed out or off the screen,
  // so only what is being looked at costs the memory. the small one is kept to go back to
  const smallOf = new WeakMap<HTMLImageElement, HTMLImageElement>();
  const fetching = new Set<HTMLImageElement>();
  let sharpenTimer: number | undefined;

  // once things have held still: not at every step of a zoom or a scroll
  function sharpenSoon() {
    window.clearTimeout(sharpenTimer);
    sharpenTimer = window.setTimeout(sharpen, 250);
  }

  function sharpen() {
    if (!reader.isConnected || settings.fit === "original") return;
    const base = widthWanted();
    // a sharp one turned away from, still held for the way back
    for (const [n, img] of images) {
      const small = smallOf.get(img);
      if (!small || img.isConnected) continue;
      img.removeAttribute("src");
      images.set(n, small);
    }
    for (const shown of reader.querySelectorAll<HTMLImageElement>(".spread img, .strip-page img")) {
      const n = Number(shown.dataset.n);
      const box = shown.getBoundingClientRect();
      const seen = box.bottom > 0 && box.top < window.innerHeight && box.right > 0 && box.left < window.innerWidth;
      const want = seen ? sharpWidth(box.width * window.devicePixelRatio, base, comic.pages[n]?.w ?? 0) : 0;
      const small = smallOf.get(shown);
      if (!want) {
        if (!small) continue;
        small.className = shown.className;
        shown.replaceWith(small);
        shown.removeAttribute("src");
        images.set(n, small);
      } else if (want > Number(shown.dataset.sharp || 0) && !fetching.has(shown)) {
        const sharp = picture(n, api.pageUrl(comic.id, n, comic.pages[n].v, want));
        sharp.dataset.base = shown.dataset.base;
        sharp.dataset.sharp = String(want);
        fetching.add(shown);
        // swapped only once decoded, or the page would go blank under the reader's eyes
        sharp.decode().then(() => {
          if (!shown.isConnected || images.get(n) !== shown) return sharp.removeAttribute("src");
          smallOf.set(sharp, small ?? shown);
          sharp.className = shown.className;
          shown.replaceWith(sharp);
          if (small) shown.removeAttribute("src");
          images.set(n, sharp);
          // zoomed out again while it was on its way
          sharpenSoon();
        }).catch(() => undefined).finally(() => fetching.delete(shown));
      }
    }
  }

  function keepNear(pages: number[]) {
    const keep = new Set(pages);
    for (const n of [...images.keys()]) {
      if (images.size <= keep.size + SPARE) break;
      if (keep.has(n)) continue;
      // its source taken away too: a picture only forgotten is decoded until the collector gets to it, which
      // under memory pressure is later than the next few turns' worth of new pages
      images.get(n)?.removeAttribute("src");
      images.delete(n);
    }
  }

  function page(): number {
    // the page the reader is up to: the last one on screen, so a spread read to the end counts as read
    const pages = shown[view];
    return pages[pages.length - 1];
  }

  // the screen upright or on its side: each keeps a side padding of its own, and turning the phone over
  // swaps which is shown
  const portrait = window.matchMedia("(orientation: portrait)");
  const pad = () => sidePadding(settings, portrait.matches);

  function applyLook() {
    reader.style.background = settings.background;
    reader.style.setProperty("--pad", `${pad()}vw`);
    reader.dataset.mode = settings.mode;
    spread.className = `spread fit-${settings.fit} count-${shown[view]?.length ?? 1}${settings.direction === "rtl" ? " rtl" : ""}`;
    reader.classList.toggle("scaling-pixels", settings.scaling === "pixels");
    reader.classList.toggle("scaling-enlarged", settings.scaling === "enlarged");
    recheckEnlarged();
  }

  // sharp pixels only where a page is enlarged: which pages are, worked out again whenever anything could
  // have changed it - a zoom, a fit, the window, a picture arriving - at most once a frame. measured on
  // screen, so a zoom, a fit and the screen's own scaling are all counted however they came about
  let enlargedFrame = 0;
  function recheckEnlarged() {
    // everything that can change how big a page is drawn comes through here
    if (widthWanted()) sharpenSoon();
    if (settings.scaling !== "enlarged" || enlargedFrame) return;
    enlargedFrame = requestAnimationFrame(() => {
      enlargedFrame = 0;
      for (const picture of reader.querySelectorAll<HTMLImageElement>(".spread img, .strip-page img")) {
        picture.classList.toggle("enlarged",
          enlarged(picture.getBoundingClientRect().width, picture.naturalWidth, window.devicePixelRatio));
      }
    });
  }

  // zoomed out, what the zoom had moved the page by is handed back to the stage's scrolling, so the page is
  // left about where it was rather than thrown back to its start
  function resetZoom() {
    const back = { left: -zoom.x / zoom.scale, top: -zoom.y / zoom.scale };
    zoom = { scale: 1, x: 0, y: 0 };
    spread.style.transform = "";
    recheckEnlarged();
    if (back.left > 0 || back.top > 0) stage.scrollBy(back);
  }

  // zoomed, the stage's own scrolling - a page wider or taller than the screen - is folded into the zoom,
  // so the page is moved one way only. the two at once fought: the stage's scroll is pulled back by the
  // browser as the zoomed page's size changes under it, the zoom moved the page to make up, and it shook
  function foldScroll() {
    if (!stage.scrollLeft && !stage.scrollTop) return;
    zoom.x -= stage.scrollLeft;
    zoom.y -= stage.scrollTop;
    stage.scrollLeft = 0;
    stage.scrollTop = 0;
  }

  function render() {
    // a glide under way belongs to what was on screen, not to what is about to be
    stopGlide();
    if (settings.mode === "webtoon") return renderStrip();
    stage.hidden = false;
    strip.hidden = true;
    resetZoom();
    applyLook();
    const pages = shown[view];
    spread.replaceChildren(...pages.map(image));
    // a page taller or wider than the screen starts where it is read from: the top, and the right-hand
    // edge when reading right to left
    stage.scrollTop = 0;
    stage.scrollLeft = settings.direction === "rtl" ? stage.scrollWidth : 0;
    const near = wanted(shown, view, settings.ahead, settings.behind);
    near.forEach(image);
    keepNear([...pages, ...near]);
    showStandIn(pages);
    updateMenu();
    pages.forEach((n) => looked.add(n));
    remember();
  }

  // webtoon: every page one under the next, scrolled through. strip.ts keeps only the pages near the screen
  // in the page, each at the place its measured size gives it
  let scrolling: Strip | null = null;

  function renderStrip() {
    stage.hidden = true;
    // and emptied: a video or YouTube player left in the one-page view plays on out of sight, sound and all.
    // its pictures are the strip's to place now; the one-page view puts its pages back when it is drawn again
    spread.replaceChildren();
    strip.hidden = false;
    applyLook();
    if (!scrolling) {
      scrolling = new Strip(strip, comic.pages, {
        picture: image,
        release(n) {
          // a picture still on its way stops being fetched: a page flown past is not worth the wait
          const picture = images.get(n);
          if (picture && !picture.complete) picture.removeAttribute("src");
          images.delete(n);
        },
        play(n, _holder, stillWanted) {
          embedPage(n, (left) => { if (stillWanted()) offer(left, n); }, stillWanted);
        },
        reading(n) {
          if (n === page()) return;
          view = viewOf(shown, n);
          updateMenu();
          shown[view].forEach((each) => looked.add(each));
          remember();
        },
        // laid out again at another zoom or fit, or scrolled on to pages just put in
        moved() {
          remember();
          recheckEnlarged();
        },
      });
    }
    scrolling.look(settings.fit, pad(), settings.gap);
    // opened again exactly where it was left: the same page, the same way down it
    scrolling.jumpTo(page(), startPart);
    startPart = 0;
    shown[view].forEach((n) => looked.add(n));
    updateMenu();
  }

  // leaving scrolling: every player stopped, every picture let go
  function clearStrip() {
    scrolling?.destroy();
    scrolling = null;
  }

  // the place is saved as the reader goes, at most every 0.8s however fast they scroll - not only once they
  // stop, which a window closed mid-scroll never gets to
  function remember() {
    if (saveTimer !== undefined) return;
    saveTimer = window.setTimeout(() => { saveTimer = undefined; save(); }, 800);
  }

  // closing: the window going away, or hidden - a save sent as the page is torn down is kept alive by the
  // browser until it is done
  function save(closing = false) {
    if (!keepingPlace) return;
    // a reader off the page - opened for an address already left - has no place to tell: its strip measures
    // nothing, and the place it worked out would be fifty pages up
    if (!reader.isConnected) return;
    const at = page();
    if (trying) {
      if (!trialKept(looked.size, at, comic.pages.length)) return;
      // being read now: from here on an ordinary comic, and the address one that opens it as one
      trying = false;
      if (location.hash.startsWith(`#/read/${comic.id}`)) history.replaceState(null, "", `#/read/${comic.id}`);
    }
    const part = settings.mode === "webtoon" && scrolling ? scrolling.partOf(at) : 0;
    const said = `${at}:${part.toFixed(3)}`;
    if (said === lastSaved) return;
    lastSaved = said;
    api.saveProgress(comic.id, at, part, closing).catch(() => { lastSaved = ""; });
  }

  // a page bigger than the screen is read through before it is turned, as a printed page is read to its
  // bottom: down one taller than the screen, across one wider, and one bigger both ways along each row and
  // down to the start of the next (zigzag). zoomed, the same through the zoomed page. true once there is
  // nothing more of it to read that way
  function readThrough(forward: boolean): boolean {
    const where = place();
    const to = zigzag(headed(where), where.furthest, { x: stage.clientWidth * 0.85, y: stage.clientHeight * 0.85 },
                      forward, settings.direction === "rtl");
    if (!to) return true;
    glideTo(where, to);
    return false;
  }

  function turn(forward: boolean) {
    if (settings.mode === "webtoon") {
      // scrolled to the very end of a chapter, or the very start, a turn goes on into the next or the last.
      // judged by where a glide under way is headed, so a turn pressed while one is still easing to the end
      // goes on rather than waiting for it
      const where = scrollPlace(strip);
      const from = headed(where);
      if (forward && from.y + strip.clientHeight >= strip.scrollHeight - 2) return onward(true);
      if (!forward && from.y <= 2) return onward(false);
      const step = strip.clientHeight * 0.85;
      const to = scrolling && settings.snapTurns ? scrolling.turnFrom(from.y, forward, step)
                                                 : from.y + (forward ? 1 : -1) * step;
      glideTo(where, { x: from.x, y: clamp(to, 0, where.furthest.y) });
      return;
    }
    if (!readThrough(forward)) return;
    const next = view + (forward ? 1 : -1);
    if (next < 0 || next >= shown.length) return onward(forward);
    // a page read zoomed in opens the next at the same zoom, so a chapter can be read through zoomed
    const kept = zoom.scale > 1.01 ? zoom.scale : 0;
    view = next;
    render();
    if (kept) zoomToStart(kept);
  }

  // zoomed to `scale` at the start of the page: its top, and the side its rows start from. a picture still
  // arriving has no size yet to be zoomed by, so it waits for it
  function zoomToStart(scale: number) {
    const at = view;
    const apply = () => {
      if (view !== at) return;
      zoom = { scale, x: 0, y: 0 };
      foldScroll();
      const { x, y } = zoomAxes();
      zoom.x = x.fits ? (x.low + x.high) / 2 : settings.direction === "rtl" ? x.low : x.high;
      zoom.y = y.fits ? (y.low + y.high) / 2 : y.high;
      paintZoom();
    };
    const waiting = [...spread.querySelectorAll("img")].find((picture) => !picture.complete);
    if (waiting) waiting.addEventListener("load", apply, { once: true });
    else apply();
  }

  // past the end of a chapter, its next chapter from the start; before its start, the one before from its
  // end - as a comic in chapters reads straight through. at the end of the last, the end
  // a jump to the chapter before opens it at its start, where a turn back opens it at its end
  function onward(forward: boolean, fromStart = forward) {
    const part = forward ? comic.next : comic.previous;
    if (!part) {
      if (!forward) return notify("This is the first page");
      return notify(comic.ended ? "The end" : "You're up to date");
    }
    window.clearTimeout(saveTimer);
    saveTimer = undefined;
    save(true);
    notify(part.title);
    location.hash = fromStart ? `#/read/${part.id}/1` : `#/read/${part.id}/999999`;
  }

  function go(n: number) {
    view = viewOf(shown, clamp(n, 0, comic.pages.length - 1));
    render();
  }

  // jumps are counted from the first page on screen: a chapter always starts a view of its own, so that
  // page is in the chapter being read, and back from a spread is back from what was read first
  function jumpBy(pages: number) {
    go(shown[view][0] + pages);
  }

  // the go-to-page box, by g or by the menu's button for a reader with no keyboard: from the first page on
  // screen, as the other jumps are counted. by the button its number is not focused (gotodialog.ts openGoto)
  function openGotoBox(typing = true) {
    openGoto({
      count: comic.pages.length,
      at: shown[view][0],
      url: (n) => api.pageUrl(comic.id, n, comic.pages[n].v),
      where: (n) => bookmarks[chapterOf(bookmarks.map((mark) => mark.start), n)]?.title ?? "",
      go,
    }, typing);
  }

  function jumpChapter(forward: boolean) {
    const target = chapterTarget(starts, shown[view][0], forward);
    if (target === null) return onward(forward, true);
    go(target);
  }

  let toastTimer: number | undefined;
  function notify(text: string) {
    toast.textContent = text;
    toast.classList.remove("hidden");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.add("hidden"), 1400);
  }

  // stand-ins: a page that is a video, a flash file or a link to a video is shown as the real thing in the
  // page's place - asked about once, then swapped in for the stand-in picture while it is on screen
  const asked = new Map<number, Promise<StandIn | null>>();
  function standInOf(n: number): Promise<StandIn | null> {
    if (!asked.has(n)) asked.set(n, api.standIn(comic.id, n).catch(() => null));
    return asked.get(n)!;
  }

  // pages whose real thing was put in and then would not play: they keep their stand-in from then on, rather
  // than trying - and failing - again each time they come round
  const gaveUp = new Set<number>();

  // the real thing in place of page n's picture; what could not be shown that way is handed to left, now or
  // later - flash can fail only once it is on the page. asking takes a moment, so by the time the answer
  // comes the page may have been scrolled away: it is only put in if still wanted
  async function embedPage(n: number, left: (found: StandIn) => void, wanted: () => boolean = () => true) {
    const found = await standInOf(n);
    if (!found?.kind) return;
    if (gaveUp.has(n)) return left(found);
    const picture = images.get(n);
    // already showing the real thing, put there by whichever asked first
    if (!picture?.isConnected) return;
    const embed = await embedFor(found);
    if (!embed) return left(found);
    if (!picture.isConnected || !wanted()) return;
    const info = comic.pages[n];
    if (info.w && info.h) embed.element.style.setProperty("--aspect", String(info.w / info.h));
    embed.element.dataset.n = String(n);
    picture.replaceWith(embed.element);
    embed.start(() => {
      gaveUp.add(n);
      if (embed.element.isConnected) embed.element.replaceWith(picture);
      left(found);
    });
  }

  async function showStandIn(pages: number[]) {
    for (const n of pages.filter((at) => comic.pages[at].standin)) {
      await embedPage(n, (left) => { if (shown[view]?.includes(n)) offer(left, n); });
    }
  }

  // a link to somewhere that cannot be embedded, or flash Ruffle could not load or play: buttons on the page
  // open it. they sit on the stand-in itself, not over the screen: in a strip, one button floating there was
  // read as belonging to the page at the top while it opened one further down
  function offer(left: StandIn, n: number) {
    const picture = images.get(n);
    const at = picture?.parentElement;
    if (!picture?.isConnected || !at) return;
    // a strip's page has a box of its own to hold them; a spread's picture is given one
    let host = at;
    if (!at.classList.contains("strip-page") && !at.classList.contains("standin-page")) {
      host = el("div", "standin-page");
      host.dataset.n = String(n);
      picture.replaceWith(host);
      host.append(picture);
    }
    // a strip offers again each time the page comes back on screen
    host.querySelector(".standin-actions")?.remove();
    const row = el("div", "standin-actions");
    // a press here is the button's, not the start of a tap that turns the page or a drag
    row.addEventListener("pointerdown", (event) => event.stopPropagation());
    const button = (label: string, open: () => void) => {
      const made = el("button", "standin-open") as HTMLButtonElement;
      made.textContent = label;
      made.onclick = (event) => { event.stopPropagation(); open(); };
      row.append(made);
    };
    // flash in the standalone app, which pywebview marks with window.pywebview, opens the flash alone (flash.ts) in
    // the system browser: the bare file there is only downloaded. in a browser that page would fail the same way
    // this one did, while the file itself goes to a Ruffle extension
    const alone = left.kind === "flash" && "pywebview" in window;
    button(left.kind === "link" ? "Open link" : left.kind === "video" ? "Play video" : "Open flash file", () => {
      if (left.kind === "video" && left.url) playVideo(left.url);
      else if (left.kind === "link" && left.address) window.open(left.address, "_blank", "noopener");
      else if (alone && left.url) window.open(flashAlone(location.href, comic.id, n, left.url), "_blank", "noopener");
      else if (left.url) window.open(left.url, "_blank", "noopener");
    });
    host.append(row);
  }

  function playVideo(url: string) {
    player.innerHTML = "";
    const video = document.createElement("video");
    video.src = url;
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    const close = el("button", "player-close");
    close.textContent = "×";
    close.onclick = () => { video.pause(); player.classList.add("hidden"); player.innerHTML = ""; };
    player.append(video, close);
    player.classList.remove("hidden");
  }

  // the bookmarks menu, drawn again whenever a page is marked or unmarked: what the archives bookmark and the
  // pages marked here. a comic with neither has none to show, only the button that marks one
  function drawBookmarks() {
    const select = menu.querySelector<HTMLSelectElement>('[data-act="bookmarks"]');
    if (!select) return;
    bookmarks = bookmarkList(comic.bookmarks, comic.marked);
    select.innerHTML = `<option value="" disabled>Bookmarks</option>` + bookmarks.map((mark, at) =>
      `<option value="${at}">${mark.mine ? "★ " : ""}${esc(mark.title)}</option>`).join("");
    select.hidden = !bookmarks.length;
  }

  // the pages on screen that are marked, which the button takes the mark off; none, and it marks the first
  const markedHere = () => shown[view].filter((n) => comic.marked.includes(n));

  async function toggleBookmark() {
    const button = menu.querySelector<HTMLButtonElement>('[data-act="mark"]')!;
    button.disabled = true;
    try {
      const marked = markedHere();
      let answer = { marked: comic.marked };
      if (!marked.length) answer = await api.addBookmark(comic.id, shown[view][0]);
      for (const n of marked) answer = await api.removeBookmark(comic.id, n);
      comic.marked = answer.marked;
      notify(marked.length ? "Bookmark taken off" : "Page bookmarked");
    } catch (error) {
      notify(refusal(error));
    } finally {
      button.disabled = false;
    }
    drawBookmarks();
    updateMenu();
  }

  // the menu: where you are, the bookmarks, and how the comic is shown
  function buildMenu() {
    menu.innerHTML = `
      <header>
        <button data-act="back" aria-label="Library">‹ Library</button>
        <div class="title">${esc(comic.title)}</div>
        <select data-act="bookmarks" aria-label="Bookmarks" title="Bookmarks"></select>
        <button data-act="mark"></button>
        <button data-act="info" aria-label="About this comic" title="About this comic">Info</button>
      </header>
      <footer>
        <div class="slider-row">
          <button data-act="first" title="First page (Home)" aria-label="First page">⏮</button>
          <button data-act="previousChapter" title="Previous chapter ([)" aria-label="Previous chapter">‹ Ch</button>
          <button data-act="behind" title="Back ten pages (Shift and arrow)" aria-label="Back ten pages">−10</button>
          <input type="range" min="0" max="${comic.pages.length - 1}" step="1" data-act="slider" aria-label="Page">
          <button data-act="ahead" title="On ten pages (Shift and arrow)" aria-label="On ten pages">+10</button>
          <button data-act="nextChapter" title="Next chapter (])" aria-label="Next chapter">Ch ›</button>
          <button data-act="last" title="Last page (End)" aria-label="Last page">⏭</button>
        </div>
        <div class="buttons">
          <button data-act="help" title="Keys and gestures (?)" aria-label="Keys and gestures">?</button>
          <label class="where">Page <input type="text" inputmode="numeric" data-act="page" aria-label="Go to page"> / ${comic.pages.length}</label>
          <button data-act="goto" title="Go to a page, seeing it first (G)" aria-label="Go to a page">Go to…</button>
          <button data-act="mode"></button>
          <button data-act="direction"></button>
          <button data-act="fit"></button>
          <button data-act="fullscreen">Full screen</button>
          <button data-act="cover">Cover…</button>
          <button data-act="more">More…</button>
        </div>
      </footer>`;
    menu.querySelector<HTMLButtonElement>('[data-act="back"]')!.onclick = () => { save(true); leave(comic); };
    // the place is saved first, so coming back from the info page opens the comic where it was left
    menu.querySelector<HTMLButtonElement>('[data-act="info"]')!.onclick = () => {
      save(true);
      location.hash = `#/info/${comic.id}`;
    };
    const bookmarkSelect = menu.querySelector<HTMLSelectElement>('[data-act="bookmarks"]')!;
    bookmarkSelect.onchange = () => { go(bookmarks[Number(bookmarkSelect.value)].start); };
    menu.querySelector<HTMLButtonElement>('[data-act="mark"]')!.onclick = toggleBookmark;
    drawBookmarks();
    const slider = menu.querySelector<HTMLInputElement>('[data-act="slider"]')!;
    const pageBox = menu.querySelector<HTMLInputElement>('[data-act="page"]')!;
    slider.oninput = () => { pageBox.value = String(Number(slider.value) + 1); };
    slider.onchange = () => go(Number(slider.value));
    // a page typed in is gone to on enter, or on leaving the box; anything not a number puts back where
    // the reader is. the box lets go of the keyboard after, so the arrows turn pages again
    pageBox.onfocus = () => pageBox.select();
    pageBox.onchange = () => {
      const n = typedPage(pageBox.value, comic.pages.length);
      if (n === null) updateMenu();
      else go(n);
    };
    pageBox.onkeydown = (event) => {
      if (event.key === "Enter") pageBox.blur();
      if (event.key === "Escape") { pageBox.value = ""; pageBox.blur(); }
    };
    const jumps: Record<string, () => void> = {
      first: () => go(0),
      last: () => go(comic.pages.length - 1),
      behind: () => jumpBy(-10),
      ahead: () => jumpBy(10),
      previousChapter: () => jumpChapter(false),
      nextChapter: () => jumpChapter(true),
      goto: () => openGotoBox(false),
    };
    for (const [act, jump] of Object.entries(jumps)) {
      menu.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!.onclick = jump;
    }
    const cycle = <K extends keyof Settings>(key: K, values: Settings[K][]) => () => {
      const now = values.indexOf(settings[key]);
      change({ [key]: values[(now + 1) % values.length] } as Partial<Settings>);
    };
    menu.querySelector<HTMLButtonElement>('[data-act="mode"]')!.onclick = cycle("mode", ["single", "spread", "webtoon"]);
    menu.querySelector<HTMLButtonElement>('[data-act="direction"]')!.onclick = cycle("direction", ["ltr", "rtl"]);
    menu.querySelector<HTMLButtonElement>('[data-act="fit"]')!.onclick = cycle("fit", ["screen", "width", "height", "original"]);
    menu.querySelector<HTMLButtonElement>('[data-act="fullscreen"]')!.onclick = toggleFullscreen;
    menu.querySelector<HTMLButtonElement>('[data-act="more"]')!.onclick = openSheet;
    menu.querySelector<HTMLButtonElement>('[data-act="help"]')!.onclick = () => openHelp("reader", settings);
    menu.querySelector<HTMLButtonElement>('[data-act="cover"]')!.onclick = openCoverSheet;
    menu.addEventListener("pointerdown", (event) => event.stopPropagation());
  }

  function updateMenu() {
    if (menu.classList.contains("hidden")) return;
    const at = page();
    const slider = menu.querySelector<HTMLInputElement>('[data-act="slider"]');
    if (slider) slider.value = String(at);
    // not while a page is being typed into it
    const pageBox = menu.querySelector<HTMLInputElement>('[data-act="page"]');
    if (pageBox && document.activeElement !== pageBox) pageBox.value = String(at + 1);
    // what has nowhere to go is greyed: no page before the first, no chapter before the first of the first
    const first = shown[view][0];
    const disable = (act: string, off: boolean) => {
      const button = menu.querySelector<HTMLButtonElement>(`[data-act="${act}"]`);
      if (button) button.disabled = off;
    };
    disable("first", first === 0);
    disable("behind", first === 0);
    disable("last", at === comic.pages.length - 1);
    disable("ahead", at === comic.pages.length - 1);
    disable("previousChapter", chapterTarget(starts, first, false) === null && !comic.previous);
    disable("nextChapter", chapterTarget(starts, first, true) === null && !comic.next);
    // the bookmark the reader is past, or the menu's own name before the first
    const bookmarkSelect = menu.querySelector<HTMLSelectElement>('[data-act="bookmarks"]');
    if (bookmarkSelect) {
      const past = chapterOf(bookmarks.map((mark) => mark.start), first);
      bookmarkSelect.value = past < 0 ? "" : String(past);
    }
    const marked = markedHere().length > 0;
    const markButton = menu.querySelector<HTMLButtonElement>('[data-act="mark"]');
    if (markButton) {
      markButton.textContent = marked ? "★" : "☆";
      markButton.title = marked ? "Take the bookmark off this page" : "Bookmark this page";
      markButton.setAttribute("aria-label", markButton.title);
      markButton.classList.toggle("on", marked);
    }
    const label = (act: string, text: string) => {
      const button = menu.querySelector<HTMLButtonElement>(`[data-act="${act}"]`);
      if (button) button.textContent = text;
    };
    label("mode", { single: "One page", spread: "Two pages", webtoon: "Scroll" }[settings.mode]);
    label("direction", settings.direction === "rtl" ? "Right to left" : "Left to right");
    label("fit", { screen: "Fit screen", width: "Fit width", height: "Fit height", original: "Actual size" }[settings.fit]);
  }

  function toggleMenu(show?: boolean) {
    const hidden = show === undefined ? !menu.classList.contains("hidden") : !show;
    menu.classList.toggle("hidden", hidden);
    if (!hidden) updateMenu();
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    else document.documentElement.requestFullscreen().catch(() => notify("Full screen is not allowed here"));
  }

  function change(changes: Partial<Settings>) {
    const at = page();
    if (scope === "comic") {
      own = { ...own, ...changes };
      api.saveComicSettings(comic.id, own).catch(() => notify("Could not save the setting"));
    } else if (scope === "series") {
      seriesOwn = { ...seriesOwn, ...changes };
      api.saveSeriesSettings(comic.id, seriesOwn).catch(() => notify("Could not save the setting"));
      // the chapter open is part of the series too: the same setting kept for it alone would win over the
      // series' and the change would seem to do nothing - as it would for a chapter set before series could be
      const shadowed = Object.keys(changes).filter((key) => key in own);
      if (shadowed.length) {
        own = Object.fromEntries(Object.entries(own).filter(([key]) => !shadowed.includes(key))) as Partial<Settings>;
        api.saveComicSettings(comic.id, own).catch(() => undefined);
      }
    } else {
      globalSettings = { ...globalSettings, ...changes };
      api.saveSettings(globalSettings).catch(() => notify("Could not save the setting"));
    }
    const wasWebtoon = settings.mode === "webtoon";
    // a scrolled comic stays as far down its page as it was: drawn again, it is put back on the page alone,
    // and a padding let go of jumped to the top of the page being read
    if (wasWebtoon && scrolling) startPart = scrolling.partOf(at);
    settings = merged(globalSettings, own, seriesOwn);
    shown = views(comic.pages, settings, starts);
    view = viewOf(shown, at);
    if (wasWebtoon && settings.mode !== "webtoon") clearStrip();
    render();
  }

  function openSheet() {
    sheet.innerHTML = `
      <h2>Reading settings</h2>
      <label class="row">Remember for
        <select data-set="scope"><option value="all">every comic</option>
          ${inSeries ? '<option value="series">this series</option><option value="comic">this chapter only</option>'
                     : '<option value="comic">this comic only</option>'}</select></label>
      <label class="row">Background <input type="color" data-set="background"></label>
      <label class="row">Page scaling
        <select data-set="scaling"><option value="smooth">Smooth</option>
          <option value="enlarged">Sharp pixels when enlarged</option>
          <option value="pixels">Sharp pixels always</option></select></label>
      <label class="row">Double-tap zoom <span class="value" data-show="tapZoom"></span>
        <input type="range" min="1.5" max="${ZOOM_MAX}" step="0.5" data-set="tapZoom"></label>
      <label class="row">Side padding (${portrait.matches ? "portrait" : "landscape"}) <span class="value" data-show="padding"></span>
        <input type="range" min="0" max="40" step="1" data-set="padding"></label>
      <label class="row">Space above and below pages <span class="value" data-show="gap"></span>
        <input type="range" min="0" max="120" step="2" data-set="gap"></label>
      <label class="row"><input type="checkbox" data-set="snapTurns"> Scrolling: a turn stops at the next page's top</label>
      <label class="row">Tap zone width <input type="range" min="0.15" max="0.45" step="0.01" data-set="zone"></label>
      <label class="row"><input type="checkbox" data-set="swapZones"> Left side goes forward</label>
      <label class="row"><input type="checkbox" data-set="coverAlone"> First page alone in two-page view</label>
      <label class="row">Pages ready ahead <input type="number" min="1" max="12" data-set="ahead"></label>
      <div class="row buttons">
        ${scope === "comic" ? `<button data-act="forget-own">Use the settings for ${
          inSeries && Object.keys(seriesOwn).length ? "the series" : "every comic"}</button>` : ""}
        ${scope === "series" ? '<button data-act="forget-series">Use the settings for every comic</button>' : ""}
        <button data-act="all-help">Every key and gesture</button>
        <button data-act="restart">Mark as unread</button>
        <button data-act="close">Done</button>
      </div>`;
    sheet.querySelector<HTMLButtonElement>('[data-act="all-help"]')!.onclick = () => openHelp("all", settings);
    const input = <T extends HTMLElement>(name: string) => sheet.querySelector<T>(`[data-set="${name}"]`)!;
    input<HTMLSelectElement>("scope").value = scope;
    // shown again, so the button for forgetting what is kept matches what changes are now kept for
    input<HTMLSelectElement>("scope").onchange = (event) => {
      scope = (event.target as HTMLSelectElement).value as Scope;
      openSheet();
    };
    input<HTMLInputElement>("background").value = settings.background;
    input<HTMLInputElement>("background").onchange = (event) => change({ background: (event.target as HTMLInputElement).value });
    input<HTMLSelectElement>("scaling").value = settings.scaling;
    input<HTMLSelectElement>("scaling").onchange = (event) =>
      change({ scaling: (event.target as HTMLSelectElement).value as Settings["scaling"] });
    const tapZoom = input<HTMLInputElement>("tapZoom");
    const tapZoomShown = sheet.querySelector<HTMLElement>('[data-show="tapZoom"]')!;
    tapZoom.value = String(settings.tapZoom);
    tapZoomShown.textContent = `${settings.tapZoom}×`;
    tapZoom.oninput = () => { tapZoomShown.textContent = `${tapZoom.value}×`; };
    tapZoom.onchange = () => change({ tapZoom: Number(tapZoom.value) });
    const padding = input<HTMLInputElement>("padding");
    const paddingShown = sheet.querySelector<HTMLElement>('[data-show="padding"]')!;
    // the padding for the way round the screen is now; the other is set by turning it over
    padding.value = String(pad());
    paddingShown.textContent = `${pad()}%`;
    // shown as it is dragged, saved when it is let go
    padding.oninput = () => {
      paddingShown.textContent = `${padding.value}%`;
      reader.style.setProperty("--pad", `${padding.value}vw`);
      scrolling?.look(settings.fit, Number(padding.value), settings.gap);
    };
    padding.onchange = () => change({ [paddingKey(portrait.matches)]: Number(padding.value) } as Partial<Settings>);
    // space between pages when scrolling, so short strips do not run together: in pixels, shown as dragged
    const gap = input<HTMLInputElement>("gap");
    const gapShown = sheet.querySelector<HTMLElement>('[data-show="gap"]')!;
    gap.value = String(settings.gap);
    gapShown.textContent = `${settings.gap}px`;
    gap.oninput = () => {
      gapShown.textContent = `${gap.value}px`;
      scrolling?.look(settings.fit, pad(), Number(gap.value));
    };
    gap.onchange = () => change({ gap: Number(gap.value) });
    input<HTMLInputElement>("snapTurns").checked = settings.snapTurns;
    input<HTMLInputElement>("snapTurns").onchange = (event) => change({ snapTurns: (event.target as HTMLInputElement).checked });
    input<HTMLInputElement>("zone").value = String(settings.zone);
    input<HTMLInputElement>("zone").onchange = (event) => change({ zone: Number((event.target as HTMLInputElement).value) });
    input<HTMLInputElement>("swapZones").checked = settings.swapZones;
    input<HTMLInputElement>("swapZones").onchange = (event) => change({ swapZones: (event.target as HTMLInputElement).checked });
    input<HTMLInputElement>("coverAlone").checked = settings.coverAlone;
    input<HTMLInputElement>("coverAlone").onchange = (event) => change({ coverAlone: (event.target as HTMLInputElement).checked });
    input<HTMLInputElement>("ahead").value = String(settings.ahead);
    input<HTMLInputElement>("ahead").onchange = (event) => change({ ahead: Number((event.target as HTMLInputElement).value) });
    const forget = sheet.querySelector<HTMLButtonElement>('[data-act="forget-own"]');
    const forgotten = () => {
      settings = merged(globalSettings, own, seriesOwn);
      shown = views(comic.pages, settings, starts);
      view = viewOf(shown, page());
      render();
      openSheet();
    };
    // a chapter's own settings forgotten falls back to its series', where it has any
    if (forget) forget.onclick = () => {
      own = {};
      scope = scopeOf(own, seriesOwn, inSeries);
      api.saveComicSettings(comic.id, {}).catch(() => undefined);
      forgotten();
    };
    const forgetSeries = sheet.querySelector<HTMLButtonElement>('[data-act="forget-series"]');
    if (forgetSeries) forgetSeries.onclick = () => {
      seriesOwn = {};
      scope = "all";
      api.saveSeriesSettings(comic.id, {}).catch(() => undefined);
      forgotten();
    };
    // marked unread, the comic is closed: the place stops being kept first, or leaving it - or the next
    // scroll - would save it straight back
    sheet.querySelector<HTMLButtonElement>('[data-act="restart"]')!.onclick = async () => {
      keepingPlace = false;
      window.clearTimeout(saveTimer);
      saveTimer = undefined;
      await api.forgetProgress(comic.id).catch(() => undefined);
      leave(comic);
    };
    sheet.querySelector<HTMLButtonElement>('[data-act="close"]')!.onclick = () => sheet.classList.add("hidden");
    sheet.addEventListener("pointerdown", (event) => event.stopPropagation());
    sheet.classList.remove("hidden");
  }

  // the page on screen as a cover: of this comic, or of the folder, series or author it is in. the first page
  // on screen, which in two pages side by side is the one read first
  function openCoverSheet() {
    const at = shown[view][0];
    const folderName = comic.place ? comic.place.split("/").pop()! : "";
    const targets: [target: string, label: string][] = [[`comic:${comic.id}`, "This comic"]];
    if (comic.place) targets.push([`folder:${comic.place}`, `The folder ${folderName}`]);
    if (comic.series) targets.push([`series:${comic.series}`, `The series ${comic.series}`]);
    if (comic.author) targets.push([`author:${comic.author}`, `The author ${comic.author}`]);
    sheet.innerHTML = `
      <h2>Page ${at + 1} as the cover of</h2>
      ${targets.map(([, label], n) => `<div class="row"><button data-target="${n}">${esc(label)}</button></div>`).join("")}
      <div class="row buttons"><button data-act="close">Cancel</button></div>`;
    sheet.querySelectorAll<HTMLButtonElement>("[data-target]").forEach((button) => {
      button.onclick = async () => {
        sheet.classList.add("hidden");
        try {
          notify(coverMessage(await api.chooseCover(targets[Number(button.dataset.target)][0], comic.id, at)));
        } catch (error) {
          notify(refusal(error));
        }
      };
    });
    sheet.querySelector<HTMLButtonElement>('[data-act="close"]')!.onclick = () => sheet.classList.add("hidden");
    sheet.addEventListener("pointerdown", (event) => event.stopPropagation());
    sheet.classList.remove("hidden");
  }

  // input: taps, double taps and pinches the same on a page and on the strip, each tap doing what its side of
  // the screen is for; swipes and one-finger panning on a page, the strip scrolled by the browser itself;
  // keys and a page-turner anywhere; the wheel at a page's end
  function tap(x: number) {
    if (!sheet.classList.contains("hidden")) return sheet.classList.add("hidden");
    const action = tapAction(x, reader.clientWidth, settings);
    if (action === "menu") return toggleMenu();
    if (!menu.classList.contains("hidden")) return toggleMenu(false);
    turn(action === "forward");
  }
  const middle = (x: number) => tapAction(x, reader.clientWidth, settings) === "menu";

  // how far across a page wider than the screen - or zoomed wider - was when the finger came down
  let swipeFrom = 0;

  const detachStage = attachGestures(stage, {
    tap,
    middle,
    doubleTap(x, y) {
      if (zoom.scale > 1.01) return resetZoom();
      zoomTo(settings.tapZoom, x, y);
    },
    start() {
      swipeFrom = place().at().x;
    },
    swipe(direction) {
      if (!swipeTurns(direction, swipeFrom, place().furthest.x)) return;
      const forward = (direction === "left") !== (settings.direction === "rtl");
      turn(forward);
    },
    drag(dx, dy) {
      stage.scrollBy({ left: -dx, top: -dy });
    },
    pan(dx, dy) {
      zoom.x += dx;
      zoom.y += dy;
      paintZoom();
    },
    pinch(scale, x, y, fromX, fromY) {
      // two fingers moved without zooming an unzoomed page scroll it, as one does
      if (scale <= 1.01 && zoom.scale <= 1.01) {
        stage.scrollBy({ left: fromX - x, top: fromY - y });
        return;
      }
      foldScroll();
      spread.classList.add("pinching");
      const at = corner();
      zoom = pinched(zoom, scale, { x: fromX - at.x, y: fromY - at.y }, { x: x - at.x, y: y - at.y });
      paintZoom();
    },
    pinchEnd() {
      spread.classList.remove("pinching");
      if (zoom.scale <= 1.01) resetZoom();
    },
    scale: () => zoom.scale,
  });

  const detachStrip = attachGestures(strip, {
    tap,
    middle,
    doubleTap(x, y) {
      scrolling?.zoomTo(scrolling.scale > 1.01 ? 1 : settings.tapZoom, x, y);
    },
    pinch(scale, x, y, fromX, fromY) {
      scrolling?.pinch(scale, x, y, fromX, fromY);
      recheckEnlarged();
    },
    pinchEnd() {
      scrolling?.settle();
    },
    scale: () => scrolling?.scale ?? 1,
    // one finger is the browser's own scrolling there, never asked about; a mouse's left button drags it,
    // across as well as down when zoomed, since a zoomed strip is scrolled rather than moved
    start() {},
    swipe() {},
    drag(dx, dy) {
      strip.scrollBy({ left: -dx, top: -dy, behavior: "instant" });
    },
    pan() {},
  }, true);

  // a right click in the app, for the page under it. looked up by where it was rather than by the event's own
  // target, which is the whole stage while a finger is captured there. beside a page it is for the first one
  // on screen: a flash movie keeps the right click for Ruffle's own menu, so its page's is had from its side
  const pageMenu = (event: MouseEvent) => {
    if (!inApp()) return;
    if (document.elementFromPoint(event.clientX, event.clientY)?.closest(".embed-flash")) return;
    event.preventDefault();
    if (holds.some((each) => each.touching())) return;
    openMenuAt(event.clientX, event.clientY);
  };
  // a finger held down, the same; its menu is up before the finger lifts, so it waits for that to be pressed
  const holds = [stage, strip].map((each) => attachHold(each, (x, y, lifted) => {
    if (inApp()) openMenuAt(x, y, lifted);
  }));

  async function openMenuAt(x: number, y: number, lifted?: Promise<void>) {
    const n = pageAtElement(document.elementFromPoint(x, y)) ?? shown[view][0];
    // asked of a plain picture too: the answer has the address that ends in its name
    const found = await standInOf(n);
    const box = reader.getBoundingClientRect();
    await openPageMenu(reader, x - box.left, y - box.top, { id: comic.id, n, title: comic.title, found }, notify, lifted);
  }
  stage.addEventListener("contextmenu", pageMenu);
  strip.addEventListener("contextmenu", pageMenu);

  // where the spread's own corner is on the screen, unzoomed: what zooming is measured from. read from its
  // place in the stage, which a transform does not move
  function corner() {
    const box = stage.getBoundingClientRect();
    return { x: box.left + spread.offsetLeft - stage.scrollLeft, y: box.top + spread.offsetTop - stage.scrollTop };
  }

  // a double tap: zoomed to `scale`, the point tapped staying where it is
  function zoomTo(scale: number, x: number, y: number) {
    foldScroll();
    const at = corner();
    const point = { x: x - at.x, y: y - at.y };
    zoom = pinched(zoom, scale, point, point);
    paintZoom();
  }

  // how far a zoomed page may be moved each way, by paintZoom's rule, and whether it fits the screen that way
  function zoomAxes() {
    const at = corner();
    const box = stage.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(stage).paddingLeft) || 0;
    const axis = (start: number, size: number, screen: number) => {
      const [low, high] = panRange(zoom.scale, start, size, screen);
      return { low, high, fits: size * zoom.scale <= screen + 4 };
    };
    return { x: axis(at.x - box.left - pad, spread.offsetWidth, stage.clientWidth - 2 * pad),
             y: axis(at.y - box.top, spread.offsetHeight, stage.clientHeight) };
  }

  // drawn as zoomed, kept from being pushed off the screen - or into the side padding, as far as the page
  // scrolls unzoomed: kept to the screen's own edges, a page zoomed a hair past 1x leapt out over the padding
  // and back as a pinch crossed it
  function paintZoom() {
    if (zoom.scale <= 1.01) return resetZoom();
    foldScroll();
    const { x, y } = zoomAxes();
    zoom.x = clamp(zoom.x, x.low, x.high);
    zoom.y = clamp(zoom.y, y.low, y.high);
    spread.style.transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;
    recheckEnlarged();
  }

  const keys = (event: KeyboardEvent) => {
    // the help, or any dialog, over the page: an arrow pressed there turns nothing under it
    if (dialogOpen()) return;
    if (helpKey(event)) {
      event.preventDefault();
      return openHelp("reader", settings);
    }
    // escape closes what was opened last first: the settings or the cover sheet over the menu, then the menu,
    // then the comic. ahead of the inputs' keys being left alone, since a slider just dragged in the sheet
    // still has them
    if (event.key === "Escape" && !sheet.classList.contains("hidden")) {
      event.preventDefault();
      return sheet.classList.add("hidden");
    }
    if ((event.target as HTMLElement).closest("input, select, textarea")) return;
    const focused = (event.target as Element).closest?.(".embed") ?? document.activeElement?.closest(".embed");
    // a video with the focus seeks and plays by key; any other key is the reader's, as on a picture page
    if (focused instanceof HTMLVideoElement) {
      const step = videoKey(event.key, event.shiftKey);
      if (step !== null) {
        event.preventDefault();
        if (step === "play") return void (focused.paused ? focused.play().catch(() => {}) : focused.pause());
        if (step.pause) focused.pause();
        return seekVideo(focused, step.by);
      }
    }
    // a flash movie played with the keyboard keeps its keys while it has them
    else if (focused) return;
    if (event.key === "f") return toggleFullscreen();
    const action = keyAction(event.key, event.shiftKey, settings.direction);
    if (!action) return;
    event.preventDefault();
    if (action === "menu") return event.key === "Escape" && menu.classList.contains("hidden") ? (save(), leave(comic)) : toggleMenu();
    if (action === "first") return go(0);
    if (action === "last") return go(comic.pages.length - 1);
    if (action === "ahead" || action === "behind") return jumpBy(action === "ahead" ? 10 : -10);
    if (action === "nextChapter" || action === "previousChapter") return jumpChapter(action === "nextChapter");
    if (action === "goto") return openGotoBox();
    if (action === "up" || action === "down") return nudge(action === "down" ? 1 : -1);
    turn(action === "forward");
  };

  // a small move, for putting a page just where it reads best, never for turning it. it eases there as a
  // mouse wheel's smooth scrolling does, rather than jumping: each press moves where the page is headed,
  // and the page closes on it a share of the way each frame - so a key held down, repeating, glides, and
  // slows to a stop when let go. a zoomed page is moved within its zoom instead
  let glide: { where: Place; target: Point; frame: number } | null = null;

  function nudge(way: number) {
    if (settings.mode !== "webtoon" && zoom.scale > 1.01) {
      zoom.y -= way * Math.max(40, stage.clientHeight * 0.08);
      paintZoom();
      return;
    }
    const scroller = settings.mode === "webtoon" ? strip : stage;
    glideBy(scroller, way * Math.max(40, scroller.clientHeight * 0.08));
  }

  // where what is read is up to across and down, as a scroll: how far it is, how far it can be, and moving
  // it. a scroller's own scroll; or, zoomed, where the zoom has moved the page to, counted from its left and
  // top edges as a scroll is - so the reading through and the glides are one for both. a way the zoomed page
  // fits the screen it is not moved
  interface Place { key: string; at(): Point; furthest: Point; set(to: Point): void }
  type Point = { x: number; y: number };

  function scrollPlace(scroller: HTMLElement): Place {
    return {
      key: scroller === strip ? "strip" : "stage",
      at: () => ({ x: scroller.scrollLeft, y: scroller.scrollTop }),
      furthest: { x: Math.max(0, scroller.scrollWidth - scroller.clientWidth),
                  y: Math.max(0, scroller.scrollHeight - scroller.clientHeight) },
      set(to) {
        scroller.scrollLeft = to.x;
        scroller.scrollTop = to.y;
      },
    };
  }

  function place(): Place {
    if (settings.mode === "webtoon") return scrollPlace(strip);
    if (zoom.scale <= 1.01) return scrollPlace(stage);
    const { x, y } = zoomAxes();
    return {
      key: "zoom",
      at: () => ({ x: x.fits ? 0 : x.high - zoom.x, y: y.fits ? 0 : y.high - zoom.y }),
      furthest: { x: x.fits ? 0 : x.high - x.low, y: y.fits ? 0 : y.high - y.low },
      set(to) {
        if (!x.fits) zoom.x = x.high - to.x;
        if (!y.fits) zoom.y = y.high - to.y;
        paintZoom();
      },
    };
  }

  // where a place is headed: where a glide under way will end, or where it is
  function headed(where: Place): Point {
    return glide && glide.where.key === where.key ? glide.target : where.at();
  }

  // move a place to `target`, easing there. a press during a glide carries on from where it was headed, so
  // presses in a row add up rather than restarting
  function glideTo(where: Place, target: Point) {
    if (glide && glide.where.key === where.key) {
      glide.target = target;
      return;
    }
    stopGlide();
    glide = { where, target, frame: requestAnimationFrame(glideOn) };
  }

  // a scroller moved down by `distance`: a nudge, or a whole page turned in scroll mode
  function glideBy(scroller: HTMLElement, distance: number) {
    const where = scrollPlace(scroller);
    const from = headed(where);
    glideTo(where, { x: from.x, y: clamp(from.y + distance, 0, where.furthest.y) });
  }

  function glideOn() {
    if (!glide) return;
    const { where, target } = glide;
    const was = where.at();
    const dx = target.x - was.x;
    const dy = target.y - was.y;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) {
      where.set(target);
      glide = null;
      return;
    }
    // at least a pixel a frame, or a page whose scroll is kept to whole pixels would never arrive
    const step = (d: number) => Math.abs(d) < 1 ? d : Math.sign(d) * Math.max(1, Math.abs(d) * 0.2);
    where.set({ x: was.x + step(dx), y: was.y + step(dy) });
    const now = where.at();
    if (now.x === was.x && now.y === was.y) {
      glide = null;
      return;
    }
    glide.frame = requestAnimationFrame(glideOn);
  }

  // a wheel or a finger takes over from a glide under way, rather than being pulled back toward it
  function stopGlide() {
    if (glide) cancelAnimationFrame(glide.frame);
    glide = null;
  }
  strip.addEventListener("wheel", stopGlide, { passive: true });
  strip.addEventListener("touchstart", stopGlide, { passive: true });
  stage.addEventListener("touchstart", stopGlide, { passive: true });
  window.addEventListener("keydown", keys);

  let wheelAt = 0;
  const wheel = (event: WheelEvent) => {
    stopGlide();
    if (settings.mode === "webtoon" || event.ctrlKey) return;
    const vertical = stage.scrollHeight - stage.clientHeight > 4;
    if (vertical && !(event.deltaY > 0 ? stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 4 : stage.scrollTop <= 4)) return;
    event.preventDefault();
    const now = performance.now();
    if (now - wheelAt < 350) return;
    wheelAt = now;
    turn(event.deltaY > 0);
  };
  stage.addEventListener("wheel", wheel, { passive: false });

  // the window closed, or the app switched away from on a phone: the place as it is this moment
  const hidden = () => { if (document.visibilityState === "hidden") save(true); };
  const closing = () => save(true);
  document.addEventListener("visibilitychange", hidden);
  window.addEventListener("pagehide", closing);

  // turned over: the other padding, and the settings open drawn again so the slider is the one now in use.
  // a slider being dragged as the phone turns is let go, rather than saved to the way round it no longer is
  const turned = () => {
    applyLook();
    scrolling?.look(settings.fit, pad(), settings.gap);
    if (!sheet.classList.contains("hidden") && sheet.querySelector('[data-set="padding"]')) openSheet();
  };
  portrait.addEventListener("change", turned);
  // a page fitted to the window grows and shrinks with it, past its own size or back under it
  window.addEventListener("resize", recheckEnlarged);

  buildMenu();
  render();
  if (trial) {
    notify(`Picked at random - your place is kept after ${TRIAL_PAGES} pages`);
  } else if (startAt === null && comic.position > 0 && comic.position >= comic.seen - 1 && comic.pages.length > comic.seen) {
    notify(`${comic.pages.length - comic.seen} new since you last read`);
  }

  return () => {
    window.clearTimeout(saveTimer);
    save(true);
    detachStage();
    detachStrip();
    clearStrip();
    window.removeEventListener("keydown", keys);
    closeGoto();
    closePageMenu();
    holds.forEach((each) => each.detach());
    document.removeEventListener("visibilitychange", hidden);
    window.removeEventListener("pagehide", closing);
    portrait.removeEventListener("change", turned);
    window.removeEventListener("resize", recheckEnlarged);
    cancelAnimationFrame(enlargedFrame);
    window.clearTimeout(sharpenTimer);
    stage.removeEventListener("wheel", wheel);
    stopGlide();
  };
}
