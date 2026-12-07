import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTheme, chooseTheme, savedTheme, THEME_KEY } from "./theme";

// the tests run with no page, so a store and a root element stand in for the browser's
let stored: Map<string, string>;
let root: { dataset: Record<string, string> };

beforeEach(() => {
  stored = new Map();
  root = { dataset: {} };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  vi.stubGlobal("document", { documentElement: root });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("theme", () => {
  it("follows the device until light or dark is chosen, whatever else was stored", () => {
    expect(savedTheme()).toBe("system");
    stored.set(THEME_KEY, "purple");
    expect(savedTheme()).toBe("system");
    stored.set(THEME_KEY, "dark");
    expect(savedTheme()).toBe("dark");
  });

  it("marks the page and keeps the choice, and going back to the device's leaves neither behind", () => {
    chooseTheme("light");
    expect(root.dataset.theme).toBe("light");
    expect(stored.get(THEME_KEY)).toBe("light");
    chooseTheme("system");
    expect(root.dataset.theme).toBeUndefined();
    expect(stored.has(THEME_KEY)).toBe(false);
  });

  it("still changes the page when there is nothing to keep the choice in", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
      removeItem: () => { throw new Error("blocked"); },
    });
    chooseTheme("dark");
    expect(root.dataset.theme).toBe("dark");
    expect(savedTheme()).toBe("system");
    applyTheme("system");
    expect(root.dataset.theme).toBeUndefined();
  });
});
