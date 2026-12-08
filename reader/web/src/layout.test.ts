import { describe, expect, it } from "vitest";
import type { ManyInfo, Page } from "./api";
import { addable, boxHtml, type InfoForm } from "./comicinfoform";
import { changeOf, holding, shownKeys } from "./comicinfodialog";
import { around, bookmarkList, chapterOf, chapterTarget, enlarged, gotoStep, keyAction, pageAt, panRange, pinched, placeStrip, stripLeft, stripTurn, swipeTurns, tapAction, trialKept, typedPage, VIDEO_FRAME, VIDEO_SEEK, videoKey, viewOf, views, wanted, type Zoom, zigzag } from "./layout";
import { clean, merged, paddingKey, scopeOf, sidePadding } from "./settings";
import { runLine, startingValues } from "./info";
import { coverMessage, refusal } from "./dom";
import { describeCover } from "./coverdialog";

const page = (w: number | null = 800, h: number | null = 1200, standin = false): Page => ({ v: "1", w, h, standin, media: null });

describe("views", () => {
  it("shows one page at a time unless asked for two", () => {
    expect(views([page(), page(), page()], { mode: "single", coverAlone: true })).toEqual([[0], [1], [2]]);
  });

  it("pairs pages, with the first alone as a book opens", () => {
    expect(views(Array.from({ length: 5 }, () => page()), { mode: "spread", coverAlone: true }))
      .toEqual([[0], [1, 2], [3, 4]]);
    expect(views(Array.from({ length: 5 }, () => page()), { mode: "spread", coverAlone: false }))
      .toEqual([[0, 1], [2, 3], [4]]);
  });

  it("never pairs a page drawn as a spread, or a stand-in", () => {
    const pages = [page(), page(), page(2400, 1200), page(), page(), page(800, 1200, true), page()];
    expect(views(pages, { mode: "spread", coverAlone: false })).toEqual([[0, 1], [2], [3, 4], [5], [6]]);
  });

  it("starts each chapter on a view of its own", () => {
    const pages = Array.from({ length: 6 }, () => page());
    expect(views(pages, { mode: "spread", coverAlone: false }, [0, 3])).toEqual([[0, 1], [2], [3, 4], [5]]);
  });

  it("pairs pages whose size is not known", () => {
    expect(views([page(null, null), page(null, null)], { mode: "spread", coverAlone: false })).toEqual([[0, 1]]);
  });

  it("finds the view a page is in", () => {
    const shown = [[0], [1, 2], [3, 4]];
    expect(viewOf(shown, 2)).toBe(1);
    expect(viewOf(shown, 3)).toBe(2);
    expect(viewOf(shown, 99)).toBe(2);
  });
});

describe("taps and keys", () => {
  const ltr = { zone: 0.33, swapZones: false, direction: "ltr" as const };
  it("turns forward on the right, back on the left, and opens the menu between", () => {
    expect(tapAction(950, 1000, ltr)).toBe("forward");
    expect(tapAction(50, 1000, ltr)).toBe("back");
    expect(tapAction(500, 1000, ltr)).toBe("menu");
  });

  it("goes forward on the left reading right to left, and swapping flips it again", () => {
    expect(tapAction(50, 1000, { ...ltr, direction: "rtl" })).toBe("forward");
    expect(tapAction(50, 1000, { ...ltr, swapZones: true })).toBe("forward");
    expect(tapAction(50, 1000, { ...ltr, direction: "rtl", swapZones: true })).toBe("back");
  });

  it("has the arrows follow the reading direction and everything else go forward", () => {
    expect(keyAction("ArrowLeft", false, "rtl")).toBe("forward");
    expect(keyAction("ArrowRight", false, "ltr")).toBe("forward");
    expect(keyAction("PageDown", false, "rtl")).toBe("forward");
    expect(keyAction(" ", true, "ltr")).toBe("back");
    expect(keyAction("q", false, "ltr")).toBeNull();
  });

  it("keeps up and down for moving the page a little, never turning it", () => {
    expect(keyAction("ArrowDown", false, "ltr")).toBe("down");
    expect(keyAction("ArrowUp", false, "rtl")).toBe("up");
    expect(keyAction("PageUp", false, "ltr")).toBe("back");
  });

  it("jumps to the ends, by ten with shift the same way round as the arrows, and by chapter with brackets", () => {
    expect(keyAction("Home", false, "ltr")).toBe("first");
    expect(keyAction("End", false, "rtl")).toBe("last");
    expect(keyAction("ArrowRight", true, "ltr")).toBe("ahead");
    expect(keyAction("ArrowLeft", true, "ltr")).toBe("behind");
    expect(keyAction("ArrowLeft", true, "rtl")).toBe("ahead");
    expect(keyAction("ArrowRight", true, "rtl")).toBe("behind");
    expect(keyAction("]", false, "rtl")).toBe("nextChapter");
    expect(keyAction("[", false, "ltr")).toBe("previousChapter");
  });

  it("has a focused video seek with the arrows, step a frame paused with , and ., and play with space, leaving shift and the rest to the reader", () => {
    expect(VIDEO_SEEK).toBe(1);
    expect(videoKey("ArrowRight", false)).toEqual({ by: VIDEO_SEEK, pause: false });
    expect(videoKey("ArrowLeft", false)).toEqual({ by: -VIDEO_SEEK, pause: false });
    expect(videoKey(".", false)).toEqual({ by: VIDEO_FRAME, pause: true });
    expect(videoKey(",", false)).toEqual({ by: -VIDEO_FRAME, pause: true });
    expect(videoKey(" ", false)).toBe("play");
    expect(keyAction(",", false, "ltr")).toBeNull();
    expect(keyAction(".", false, "ltr")).toBeNull();
    expect(videoKey("ArrowRight", true)).toBeNull();
    expect(videoKey(" ", true)).toBeNull();
    expect(videoKey("PageDown", false)).toBeNull();
    expect(videoKey("ArrowDown", false)).toBeNull();
  });
});

describe("jumps", () => {
  const starts = [0, 10, 20];
  it("go on to the next chapter's start, or leave the comic past its last", () => {
    expect(chapterTarget(starts, 3, true)).toBe(10);
    expect(chapterTarget(starts, 10, true)).toBe(20);
    expect(chapterTarget(starts, 25, true)).toBeNull();
    expect(chapterTarget([5, 10], 2, true)).toBe(5);
  });

  it("go back to the start of the chapter being read, and from there to the one before", () => {
    expect(chapterTarget(starts, 15, false)).toBe(10);
    expect(chapterTarget(starts, 10, false)).toBe(0);
    expect(chapterTarget(starts, 0, false)).toBeNull();
    expect(chapterTarget([5, 10], 5, false)).toBe(0);
    expect(chapterTarget([5, 10], 2, false)).toBeNull();
  });

  it("take a comic with no chapters inside it as one, so back goes to its start before the comic before", () => {
    expect(chapterTarget([], 4, true)).toBeNull();
    expect(chapterTarget([], 4, false)).toBe(0);
    expect(chapterTarget([], 0, false)).toBeNull();
  });

  it("read a typed page from one, kept within the comic", () => {
    expect(typedPage("12", 50)).toBe(11);
    expect(typedPage(" 1 ", 50)).toBe(0);
    expect(typedPage("0", 50)).toBe(0);
    expect(typedPage("999", 50)).toBe(49);
    expect(typedPage("", 50)).toBeNull();
    expect(typedPage("abc", 50)).toBeNull();
  });

  it("open the go-to-page box on g, either case", () => {
    expect(keyAction("g", false, "ltr")).toBe("goto");
    expect(keyAction("G", true, "rtl")).toBe("goto");
  });

  it("move the page chosen in the box by the number, whichever way the comic reads", () => {
    expect(gotoStep("ArrowLeft", false)).toBe(-1);
    expect(gotoStep("ArrowRight", false)).toBe(1);
    expect(gotoStep("ArrowLeft", true)).toBe(-10);
    expect(gotoStep("ArrowRight", true)).toBe(10);
    expect(gotoStep("ArrowUp", false)).toBe(-10);
    expect(gotoStep("ArrowDown", false)).toBe(10);
    // typed into the box, not a step
    expect(gotoStep("5", false)).toBeNull();
    expect(gotoStep("Enter", false)).toBeNull();
  });

  it("show the pages around the one chosen, it in the middle, nothing past either end", () => {
    expect(around(5, 50, 2)).toEqual([3, 4, 5, 6, 7]);
    expect(around(0, 50, 2)).toEqual([null, null, 0, 1, 2]);
    expect(around(49, 50, 2)).toEqual([47, 48, 49, null, null]);
    expect(around(0, 1, 2)).toEqual([null, null, 0, null, null]);
  });
});

describe("pages made ready", () => {
  it("are the nearest ahead first, then behind", () => {
    const shown = [[0], [1], [2], [3], [4], [5]];
    expect(wanted(shown, 2, 3, 1)).toEqual([3, 1, 4, 5]);
    expect(wanted(shown, 5, 3, 1)).toEqual([4]);
  });

  it("find the page at the top of the screen in a long strip", () => {
    const tops = [0, 900, 1800, 1800, 2400, 5000];
    const strip = { length: tops.length, at: (n: number) => tops[n] };
    expect(pageAt(strip, 0)).toBe(0);
    expect(pageAt(strip, 899)).toBe(0);
    expect(pageAt(strip, 900)).toBe(1);
    // a page of no height yet shares its top with the next: the later one is where the reader is
    expect(pageAt(strip, 1800)).toBe(3);
    expect(pageAt(strip, 99999)).toBe(5);
    expect(pageAt({ length: 0, at: () => 0 }, 10)).toBe(0);
  });

  it("are placed one under the next by their measured sizes, for each fit", () => {
    const pages = [{ w: 800, h: 200 }, { w: 800, h: 1200 }, { w: null, h: null }];
    const width = placeStrip(pages, "width", 400, 1000);
    expect([...width.heights]).toEqual([100, 600, 400]);
    expect([...width.tops]).toEqual([0, 100, 700]);
    expect(width.total).toBe(1100);
    // fitted to the screen, a tall page shrinks to the screen's height and a strip stays as wide as allowed
    const screen = placeStrip(pages, "screen", 400, 300);
    expect([...screen.widths].slice(0, 2)).toEqual([400, 200]);
    expect([...screen.heights].slice(0, 2)).toEqual([100, 300]);
    // space above and below every page
    const spaced = placeStrip(pages, "width", 400, 1000, 10);
    expect([...spaced.tops]).toEqual([10, 130, 750]);
    expect(spaced.total).toBe(1160);
    const original = placeStrip(pages, "original", 400, 1000);
    expect([...original.widths].slice(0, 2)).toEqual([800, 800]);
    expect(original.widest).toBe(800);
  });

  it("know which chapter a page is in", () => {
    expect(chapterOf([0, 10, 20], 15)).toBe(1);
    expect(chapterOf([5, 10], 2)).toBe(-1);
  });

  it("list the archive's bookmarks and the pages marked, in page order, a page both only once", () => {
    const list = bookmarkList([{ title: "Chapter 1", start: 0 }, { title: "Chapter 2", start: 10 }], [14, 0, 3]);
    expect(list).toEqual([
      { title: "Chapter 1", start: 0, mine: true },
      { title: "Page 4", start: 3, mine: true },
      { title: "Chapter 2", start: 10, mine: false },
      { title: "Page 15", start: 14, mine: true },
    ]);
    expect(bookmarkList([], [])).toEqual([]);
  });
});

describe("the info page", () => {
  const run = { updated: null, pages_saved: 3, completed: true, stop_reason: "no next button", exit_code: 0 };
  it("says how the last update went in a line", () => {
    expect(runLine(run)).toBe("at an unknown time · 3 pages saved · caught up · no next button");
    expect(runLine({ ...run, pages_saved: 0, completed: false, exit_code: 4, stop_reason: null }))
      .toBe("at an unknown time · nothing new · stopped (exit 4)");
    expect(runLine(null)).toBe("");
  });

  const form: InfoForm = {
    fields: [["title", "Title", false], ["series", "Series", false], ["writer", "Writer", false], ["year", "Year", false]],
    extra: [["Volume", "Volume", false], ["Publisher", "Publisher", false], ["Format", "Format", false],
            ["Manga", "Manga (reading direction)", false]],
    numbers: ["year", "Volume"], choices: { Manga: ["Unknown", "No", "Yes", "YesAndRightToLeft"] },
  };
  const info = {
    id: "a", title: "MyComic", name: "MyComic", author: null, cover: null, coverChosen: false, coverFit: "fill" as const, kind: "archive", place: "", pages: 3,
    ended: false, links: [], folder: null, files: [], pageCount: null, lastRun: null, updated: null,
    version: null, editable: true, form,
    about: { title: "MyComic", series: "MyComic", web: "https://example.com/" },
    said: { writer: "SomeAuthor", year: 2014, Publisher: "SomePublisher" },
    says: { title: "MyComic", series: "MyComic", Manga: "YesAndRightToLeft" },
    worked: { title: "MyComic", series: "MyComic", web: "https://example.com/", Format: "Web Comic" },
  };

  it("starts editing a scraped comic from what was said by hand, with the rest greyed in", () => {
    expect(startingValues({ ...info, scraped: true })).toEqual({
      values: { writer: "SomeAuthor", year: "2014", Publisher: "SomePublisher" },
      worked: { title: "MyComic", series: "MyComic", web: "https://example.com/", Format: "Web Comic" },
      // the tags beyond the nine said or worked out, in the schema's order
      extras: ["Publisher", "Format"],
    });
  });

  it("starts editing an archive from elsewhere from everything its ComicInfo says", () => {
    const { values, extras } = startingValues({ ...info, scraped: false });
    expect(values).toEqual({ title: "MyComic", series: "MyComic", Manga: "YesAndRightToLeft" });
    expect(extras).toEqual(["Manga"]);
  });

  it("offers only the tags not on the form yet", () => {
    expect(addable(form, ["Publisher", "Manga"]).map(([key]) => key)).toEqual(["Volume", "Format"]);
  });

  it("draws a tag with a list of choices as a list, its empty choice saying what empty means", () => {
    const html = boxHtml(form, ["Manga", "Manga (reading direction)", false], { value: "No", hint: "mixed", removable: true });
    expect(html).toContain('<option value="">(mixed)</option>');
    expect(html).toContain("<option selected>No</option>");
    expect(html).toContain('data-remove="Manga"');
  });
});

describe("a folder's ComicInfo", () => {
  const form: InfoForm = { fields: [["title", "Title", false], ["writer", "Writer", false], ["genre", "Genre", false]],
                           extra: [["Publisher", "Publisher", false], ["LanguageISO", "Language", false]],
                           numbers: [], choices: {} };
  const many: ManyInfo = {
    comics: 3, scraped: 1, archives: 4, stamps: {}, form,
    fields: { writer: { value: null, mixed: true }, genre: { value: "Comedy", mixed: false },
              LanguageISO: { value: null, mixed: true } },
  };

  it("shows the nine but the title, then every other tag any comic says, in the form's order", () => {
    expect(shownKeys(many)).toEqual(["writer", "genre", "LanguageISO"]);
    expect(holding(many)).toBe("3 comics, 4 archives, 1 kept up to date by the scraper");
  });

  it("writes only what was changed: never a mixed box left empty, nor a box put back as it was", () => {
    expect(changeOf(many, "writer", "")).toBeNull();
    expect(changeOf(many, "writer", "SomeAuthor")).toBe("SomeAuthor");
    expect(changeOf(many, "genre", "Comedy")).toBeNull();
    // emptying a box every comic agreed on takes it out of every one
    expect(changeOf(many, "genre", "")).toBe("");
    expect(changeOf(many, "Publisher", "SomePublisher")).toBe("SomePublisher");
  });
});

describe("covers and refusals", () => {

  it("says where a cover went, or why it stayed in the reader", () => {
    expect(coverMessage({ shelf: "CBZs/MyComic.jpg", note: null })).toBe("Cover set, and saved as CBZs/MyComic.jpg");
    expect(coverMessage({ shelf: null, note: null })).toBe("Cover set");
    expect(coverMessage({ note: "kept in the reader only: it could not be written beside the comic (Permission denied)" }))
      .toBe("Cover set, kept in the reader only: it could not be written beside the comic (Permission denied)");
  });

  it("says what a cover is now, how it is turned, and where it is kept", () => {
    const state = { target: "folder:CBZs/SomeAuthor", v: "u1", chosen: true, how: "address" as const,
                    from: "https://example.com/logo.png", page: null, turn: 90, fit: "width" as const,
                    shelf: "CBZs/SomeAuthor/cover.png",
                    shelfable: true };
    expect(describeCover(state, false))
      .toBe("From https://example.com/logo.png, turned 90°. Saved on the shelf as CBZs/SomeAuthor/cover.png.");
    expect(describeCover({ ...state, how: "page", page: 3, turn: 0, shelf: null, shelfable: false }, true))
      .toBe("Page 3. Kept in the reader only: there is nowhere on the shelf for this one.");
    expect(describeCover({ ...state, chosen: false, how: null, from: null, turn: 0, shelf: null }, false))
      .toBe("The first comic's cover");
  });

  it("says why a change was refused in the server's own words", () => {
    expect(refusal(new Error('409 {"detail":"Try again in a few minutes."}'))).toBe("Try again in a few minutes.");
    expect(refusal(new Error("500 Internal Server Error"))).toBe("500 Internal Server Error");
  });
});

describe("a comic opened at random", () => {
  it("keeps its place once five pages are seen, or the last one is", () => {
    expect(trialKept(4, 3, 100)).toBe(false);
    expect(trialKept(5, 4, 100)).toBe(true);
    expect(trialKept(1, 99, 100)).toBe(true);
    // a comic shorter than five pages is kept only read to its end
    expect(trialKept(2, 1, 3)).toBe(false);
    expect(trialKept(3, 2, 3)).toBe(true);
  });
});

describe("settings", () => {
  it("lets a comic's own settings win over every comic's", () => {
    expect(merged({ fit: "width", direction: "ltr" }, { direction: "rtl" })).toMatchObject({ fit: "width", direction: "rtl", mode: "single" });
  });

  it("puts a series' settings between every comic's and one chapter's own", () => {
    expect(merged({ gap: 20, padding: 10, fit: "width" }, { fit: "original" }, { gap: 0, fit: "screen" }))
      .toMatchObject({ gap: 0, padding: 10, fit: "original" });
  });

  it("snaps a scrolled comic's turns unless a series of one endless strip turns it off", () => {
    expect(merged({}, {}).snapTurns).toBe(true);
    expect(merged({}, {}, { snapTurns: false }).snapTurns).toBe(false);
    expect(clean({ snapTurns: "no" as never })).toEqual({});
  });

  it("keeps a change for the nearest that has settings of its own", () => {
    expect(scopeOf({ gap: 0 }, { gap: 4 }, true)).toBe("comic");
    expect(scopeOf({}, { gap: 4 }, true)).toBe("series");
    expect(scopeOf({}, {}, true)).toBe("all");
    // what was kept for a series it is no longer part of says nothing
    expect(scopeOf({}, { gap: 4 }, false)).toBe("all");
  });

  it("drops what it does not know and keeps numbers in range", () => {
    expect(clean({ fit: "sideways" as never, zone: 0.9, ahead: 100, background: "red" })).toEqual({ zone: 0.45, ahead: 12 });
  });

  it("keeps side padding between none and 40% a side", () => {
    expect(clean({ padding: 75 })).toEqual({ padding: 40 });
    expect(clean({ padding: -5 })).toEqual({ padding: 0 });
    expect(clean({ padding: 12.4 })).toEqual({ padding: 12 });
    expect(clean({ paddingPortrait: 75 })).toEqual({ paddingPortrait: 40 });
  });

  it("keeps a side padding for a portrait screen apart, the one padding until it is set", () => {
    const one = merged({ padding: 15 }, {});
    expect([sidePadding(one, false), sidePadding(one, true)]).toEqual([15, 15]);
    const both = merged({ padding: 15, paddingPortrait: 0 }, {});
    expect([sidePadding(both, false), sidePadding(both, true)]).toEqual([15, 0]);
    expect([paddingKey(false), paddingKey(true)]).toEqual(["padding", "paddingPortrait"]);
  });

  it("keeps how pages are scaled only when it is one it knows, smooth until it is set", () => {
    expect(clean({ scaling: "pixels" })).toEqual({ scaling: "pixels" });
    expect(clean({ scaling: "blocky" as never })).toEqual({});
    expect(merged({}, {}).scaling).toBe("smooth");
  });

  it("keeps a double tap's zoom in halves, between 1.5 and as far as a pinch goes", () => {
    expect(merged({}, {}).tapZoom).toBe(2.5);
    expect(clean({ tapZoom: 3 })).toEqual({ tapZoom: 3 });
    expect(clean({ tapZoom: 2.3 })).toEqual({ tapZoom: 2.5 });
    expect(clean({ tapZoom: 1 })).toEqual({ tapZoom: 1.5 });
    expect(clean({ tapZoom: 40 })).toEqual({ tapZoom: 6 });
    expect(clean({ tapZoom: Number.NaN })).toEqual({});
  });
});

describe("pages drawn bigger than they are", () => {
  it("counts a page drawn past its own pixels as enlarged, and one at or under them as not", () => {
    // a 784-pixel page zoomed 2.5 times
    expect(enlarged(1960, 784, 1)).toBe(true);
    expect(enlarged(784, 784, 1)).toBe(false);
    expect(enlarged(600, 784, 1)).toBe(false);
  });

  it("counts the screen's own scaling, which stretches a page shown at its size", () => {
    expect(enlarged(784, 784, 1.5)).toBe(true);
    expect(enlarged(600, 1200, 2)).toBe(false);
  });

  it("does not flip on a rounding's worth over, nor on a picture with no size yet", () => {
    expect(enlarged(786, 784, 1)).toBe(false);
    expect(enlarged(500, 0, 1)).toBe(false);
  });
});

describe("zooming by hand", () => {
  // where a point of the page is on the screen, zoomed
  const onScreen = (zoom: Zoom, x: number, y: number) => [zoom.x + zoom.scale * x, zoom.y + zoom.scale * y];

  it("keeps what is under the fingers under them as they spread and move", () => {
    const start: Zoom = { scale: 1.5, x: -40, y: -10 };
    // the point of the page under (200, 300) before the fingers moved
    const page = [(200 - start.x) / start.scale, (300 - start.y) / start.scale];
    const after = pinched(start, 3, { x: 200, y: 300 }, { x: 260, y: 280 });
    expect(after.scale).toBe(3);
    expect(onScreen(after, page[0], page[1]).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([260, 280]);
  });

  it("carries the page along with two fingers that move without spreading", () => {
    expect(pinched({ scale: 2, x: 0, y: 0 }, 2, { x: 100, y: 100 }, { x: 130, y: 90 })).toEqual({ scale: 2, x: 30, y: -10 });
  });

  it("turns a page wider than the screen by swipe only once it is dragged to its edge", () => {
    // a page that fits always turns
    expect(swipeTurns("left", 0, 0)).toBe(true);
    // 600 more than the screen: a swipe left at the start, or part way, was dragging it across
    expect(swipeTurns("left", 0, 600)).toBe(false);
    expect(swipeTurns("left", 300, 600)).toBe(false);
    expect(swipeTurns("left", 600, 600)).toBe(true);
    expect(swipeTurns("right", 600, 600)).toBe(false);
    expect(swipeTurns("right", 0, 600)).toBe(true);
  });

  it("never pushes a zoomed page off the screen", () => {
    // 1000 across zoomed twice on a 400 screen, its corner at 0: it may move between -1600 and 0
    expect(panRange(2, 0, 1000, 400)).toEqual([-1600, 0]);
    // still smaller than the screen, it stays on it
    expect(panRange(1.2, 50, 200, 400)).toEqual([-50, 110]);
  });

  it("reads a page bigger than the screen both ways along each row, then down to the next", () => {
    const furthest = { x: 600, y: 900 };
    const step = { x: 340, y: 680 };
    // left to right: across, across to the row's end, then down and back to the left
    expect(zigzag({ x: 0, y: 0 }, furthest, step, true, false)).toEqual({ x: 340, y: 0 });
    expect(zigzag({ x: 340, y: 0 }, furthest, step, true, false)).toEqual({ x: 600, y: 0 });
    expect(zigzag({ x: 600, y: 0 }, furthest, step, true, false)).toEqual({ x: 0, y: 680 });
    expect(zigzag({ x: 600, y: 900 }, furthest, step, true, false)).toBeNull();
    // back the same way: to the row's start, then up and to the end of the row above
    expect(zigzag({ x: 0, y: 680 }, furthest, step, false, false)).toEqual({ x: 600, y: 0 });
    expect(zigzag({ x: 0, y: 0 }, furthest, step, false, false)).toBeNull();
    // right to left: rows start on the right
    expect(zigzag({ x: 600, y: 0 }, furthest, step, true, true)).toEqual({ x: 260, y: 0 });
    expect(zigzag({ x: 0, y: 0 }, furthest, step, true, true)).toEqual({ x: 600, y: 680 });
  });

  it("reads a page bigger one way only along that way, as before", () => {
    const step = { x: 340, y: 680 };
    expect(zigzag({ x: 0, y: 0 }, { x: 0, y: 900 }, step, true, false)).toEqual({ x: 0, y: 680 });
    expect(zigzag({ x: 0, y: 0 }, { x: 600, y: 0 }, step, true, false)).toEqual({ x: 340, y: 0 });
    expect(zigzag({ x: 0, y: 0 }, { x: 0, y: 0 }, step, true, false)).toBeNull();
  });
});

describe("turning in a scrolled comic", () => {
  // a screen 1000 tall, a step 850, a gap of 10 above and below every page
  const screen = 1000;
  const step = 850;
  const turn = (at: number, tops: Float64Array, forward: boolean) => stripTurn(at, screen, tops, 10, forward, step);

  it("steps through a tall page, then brings the next to the top once its edge is on screen", () => {
    // pages 2400 tall: edges at 2420 and 4840
    const { tops } = placeStrip([page(400, 2400), page(400, 2400), page(400, 2400)], "width", 400, screen, 10);
    let at = 0;
    at = turn(at, tops, true);
    expect(at).toBe(850);
    at = turn(at, tops, true);
    expect(at).toBe(1700);
    // the edge at 2420 is on screen now: the next page to the top, never back up to the end of this one
    at = turn(at, tops, true);
    expect(at).toBe(2420);
    at = turn(at, tops, true);
    expect(at).toBe(3270);
  });

  it("brings the next page up when this one ends exactly at the screen's bottom", () => {
    const { tops } = placeStrip([page(400, 2400), page(400, 2400)], "width", 400, screen, 10);
    expect(turn(2420 - screen, tops, true)).toBe(2420);
  });

  it("turns one page at a time through pages shorter than the screen, forward and back", () => {
    // pages 300 tall: edges every 320
    const { tops } = placeStrip(Array.from({ length: 8 }, () => page(400, 300)), "width", 400, screen, 10);
    expect(turn(0, tops, true)).toBe(320);
    expect(turn(320, tops, true)).toBe(640);
    // back: the last edge above the screen's bottom is put at the bottom, a page further up each time
    expect(turn(640, tops, false)).toBe(1600 - screen);
    expect(turn(600, tops, false)).toBe(1280 - screen);
  });

  it("goes back the same way round: a step up a tall page, then the page above ending at the bottom", () => {
    const { tops } = placeStrip([page(400, 2400), page(400, 2400)], "width", 400, screen, 10);
    // at the second page's top, its edge right at the screen's top: the first page's end to the bottom
    expect(turn(2420, tops, false)).toBe(2420 - screen);
    // the edge on screen, a little way down
    expect(turn(2000, tops, false)).toBe(2420 - screen);
    // no edge in sight: a step up
    expect(turn(3500, tops, false)).toBe(2650);
    expect(turn(1000, tops, false)).toBe(150);
  });

  it("lays a scrolled comic out bigger, the gap between pages as it was", () => {
    const pages = [page(800, 1200), page(800, 1200)];
    const zoomed = placeStrip(pages, "width", 400, 1000, 10, 2);
    expect([...zoomed.widths]).toEqual([800, 800]);
    expect([...zoomed.tops]).toEqual([10, 10 + 1200 + 20]);
    expect(placeStrip(pages, "original", 400, 1000, 0, 1.5).widest).toBe(1200);
  });

  it("centres a scrolled page on the screen whatever the widest page, and starts a wider one at the left", () => {
    // a panorama 3600 across among pages of 1000, on a screen 1366 wide
    expect(stripLeft(1000, 1366)).toBe(183);
    expect(stripLeft(3600, 1366)).toBe(0);
    expect(stripLeft(1366, 1366)).toBe(0);
  });
});

