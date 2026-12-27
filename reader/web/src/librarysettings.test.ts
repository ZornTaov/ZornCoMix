import { describe, expect, it } from "vitest";
import { cleanLibrary, hiddenPath, libraryDefaults } from "./librarysettings";

describe("library settings", () => {
  it("starts from the defaults, and keeps only what it knows at sensible values", () => {
    expect(cleanLibrary(undefined)).toEqual(libraryDefaults);
    expect(cleanLibrary({ recentDays: 30.4, clearRead: true, randomStarted: true, other: 1 } as never))
      .toEqual({ ...libraryDefaults, recentDays: 30, clearRead: true, randomStarted: true });
    expect(cleanLibrary({ randomStarted: 1 } as never).randomStarted).toBe(false);
    expect(cleanLibrary({ recentDays: -5 }).recentDays).toBe(0);
    expect(cleanLibrary({ recentDays: 10_000 }).recentDays).toBe(365);
    expect(cleanLibrary({ recentDays: "7", clearRead: "yes" } as never)).toEqual(libraryDefaults);
  });

  it("hides nothing, and shows nothing hidden, until told", () => {
    expect(libraryDefaults.hidden).toEqual([]);
    expect(libraryDefaults.showHidden).toBe(false);
    expect(cleanLibrary({ showHidden: "yes" } as never).showHidden).toBe(false);
    expect(cleanLibrary({ showHidden: true }).showHidden).toBe(true);
  });

  it("keeps the hidden list as clean paths, each once, and never one that would hide the whole library", () => {
    expect(hiddenPath(" /Adult/ ")).toBe("Adult");
    expect(cleanLibrary({ hidden: ["Adult", "/Adult/", "Webcomics/Oglaf", "", "  ", "/", 3, null] } as never).hidden)
      .toEqual(["Adult", "Webcomics/Oglaf"]);
    expect(cleanLibrary({ hidden: "Adult" } as never).hidden).toEqual([]);
  });

  it("does not share the default list with what it returns", () => {
    const first = cleanLibrary(undefined);
    first.hidden.push("Adult");
    expect(cleanLibrary(undefined).hidden).toEqual([]);
  });
});
