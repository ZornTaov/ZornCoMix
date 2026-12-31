import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { chooseSmallerPages } from "./smaller";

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

  it("asks for a page as wide as the screen's longer side, however it is turned", () => {
    chooseSmallerPages(true);
    expect(api.pageUrl("abc", 3, "v1")).toBe("/api/comics/abc/pages/3?v=v1&w=1280");
    // the fit that shows a page at its own size asks for no width
    expect(api.pageUrl("abc", 3, "v1", 0)).toBe("/api/comics/abc/pages/3?v=v1");
  });
});
