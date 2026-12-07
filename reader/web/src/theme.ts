// light, dark, or whatever the device prefers, kept in this browser alone: a laptop can stay dark while a
// phone follows its own setting, and a choice the server held would arrive only after the page had drawn.
// public/theme.js applies the same key before the first paint, so a forced theme never flashes the other one
export type Theme = "system" | "light" | "dark";

export const THEME_KEY = "zcm-theme";
export const THEME_LABELS: Record<Theme, string> = { system: "Same as the device", light: "Light", dark: "Dark" };

export function savedTheme(): Theme {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch { /* nothing to read it from */ }
  return "system";
}

export function applyTheme(theme: Theme): void {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

export function chooseTheme(theme: Theme): void {
  applyTheme(theme);
  try {
    if (theme === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, theme);
  } catch { /* nothing to keep it in; it holds until the page is left */ }
}

// another tab of the reader changed it: follow, so two open tabs never disagree
export function followOtherTabs(): void {
  window.addEventListener("storage", (event) => {
    if (event.key === THEME_KEY || event.key === null) applyTheme(savedTheme());
  });
}
