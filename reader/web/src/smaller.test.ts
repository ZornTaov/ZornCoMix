import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { chooseSmallerPages, sharpWidth } from "./smaller";

let stored: Map<string, string>;

beforeEach(() => {
  stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  vi.stubGlobal("window", { screen: { width: 800, height: 1280 }, devicePixelRatio: 1 });
});

describe("smaller copies of huge pages", () => {
  it("asks for the page as it is until the device says otherwise", () => {
    expect(api.pageUrl("abc", 3, "v1")).toBe("/api/comics/abc/pages/3?v=v1");
  });

  it("fetches a sharper copy only once the small one is stretched, and never past the page's own width", () => {
    expect(sharpWidth(1280, 1280, 4500)).toBe(0);
    expect(sharpWidth(1600, 1280, 4500)).toBe(0);
    expect(sharpWidth(3200, 1280, 4500)).toBe(3200);
    expect(sharpWidth(3300, 1280, 4500)).toBe(3840);
    expect(sharpWidth(7680, 1280, 4500)).toBe(4500);
    // a page no wider than what was asked for was never made smaller
    expect(sharpWidth(3200, 1280, 1200)).toBe(0);
  });

  it("asks for a page as wide as the screen's longer side, however it is turned", () => {
    chooseSmallerPages(true);
    expect(api.pageUrl("abc", 3, "v1")).toBe("/api/comics/abc/pages/3?v=v1&w=1280");
    // the fit that shows a page at its own size asks for no width
    expect(api.pageUrl("abc", 3, "v1", 0)).toBe("/api/comics/abc/pages/3?v=v1");
  });
});
