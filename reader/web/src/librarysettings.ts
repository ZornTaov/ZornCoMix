// how the library's shelves are drawn, kept on the server once for every device, apart from how a comic is
// read: those are kept per comic and series, and a shelf is neither
import { api } from "./api";
import { el, refusal } from "./dom";
import { chooseTheme, savedTheme, type Theme, THEME_LABELS } from "./theme";

export interface LibrarySettings {
  // how many days a comic that gained pages stays under "recently updated"; 0 leaves the shelf out
  recentDays: number;
  // a comic read to its end since it grew - its new pages read - is taken off "recently updated" at once,
  // rather than staying there with nothing left to read until its days are up
  clearRead: boolean;
  // Random picks only from what has a place kept, for when what is wanted is to carry on with something
  randomStarted: boolean;
  // folders and comics left off every shelf, the search and Random, as paths in the library ("Adult",
  // "Webcomics/Oglaf"): for showing the reader to someone without what is not for them. a filter and not a
  // lock - a comic's own address still opens it
  hidden: string[];
  // the hidden ones shown after all, for everyone who opens the library: one switch, so it is the first thing
  // to turn back off
  showHidden: boolean;
}

export const libraryDefaults: LibrarySettings = {
  recentDays: 14, clearRead: false, randomStarted: false, hidden: [], showHidden: false,
};

export const MAX_RECENT_DAYS = 365;

// a path as the list keeps it: no slash at either end, nothing for the whole library - "" would hide it all
export function hiddenPath(given: string): string {
  return given.trim().replace(/^\/+|\/+$/g, "");
}

// only what this version knows, at sensible values, whatever an older or newer page stored
export function cleanLibrary(given: Partial<LibrarySettings> | null | undefined): LibrarySettings {
  // its own list, never the defaults' one, which a push to what this returns would change for every caller
  const out = { ...libraryDefaults, hidden: [] as string[] };
  if (!given) return out;
  if (typeof given.recentDays === "number" && Number.isFinite(given.recentDays)) {
    out.recentDays = Math.min(MAX_RECENT_DAYS, Math.max(0, Math.round(given.recentDays)));
  }
  if (typeof given.clearRead === "boolean") out.clearRead = given.clearRead;
  if (typeof given.randomStarted === "boolean") out.randomStarted = given.randomStarted;
  if (typeof given.showHidden === "boolean") out.showHidden = given.showHidden;
  if (Array.isArray(given.hidden)) {
    const paths = given.hidden.filter((each): each is string => typeof each === "string").map(hiddenPath).filter(Boolean);
    out.hidden = [...new Set(paths)];
  }
  return out;
}

// the library's settings, each saved as it is changed, as the reading settings are
export function openLibrarySettings(current: LibrarySettings, changed: (settings: LibrarySettings) => void): void {
  let settings = { ...current };
  const back = el("div", "dialog-back");
  back.innerHTML = `
    <div class="dialog" role="dialog" aria-modal="true" aria-label="Library settings">
      <h2>Library settings</h2>
      <div class="dialog-row">
        <label>Keep comics under <i>Recently updated</i> for
          <input type="number" name="recentDays" min="0" max="${MAX_RECENT_DAYS}" step="1" inputmode="numeric"> days</label>
      </div>
      <p class="muted">0 leaves the shelf out.</p>
      <div class="dialog-row">
        <label><input type="checkbox" name="clearRead"> Reading a comic's new pages takes it off <i>Recently updated</i></label>
      </div>
      <div class="dialog-row">
        <label><input type="checkbox" name="randomStarted"> <i>Random</i> picks only from comics already started</label>
      </div>
      <div class="dialog-row">
        <label><input type="checkbox" name="showHidden"> Show the hidden comics</label>
      </div>
      <p class="muted">A comic or folder is hidden from its ⋯ menu. Hidden ones are left off the shelves, the
        search and <i>Random</i>, for everyone who opens the library, until this is ticked.</p>
      <div class="hidden-list"></div>
      <div class="dialog-row">
        <label>Theme <select name="theme">${(Object.keys(THEME_LABELS) as Theme[]).map((each) =>
          `<option value="${each}">${THEME_LABELS[each]}</option>`).join("")}</select></label>
      </div>
      <p class="muted">The theme is kept on this device only.</p>
      <p class="form-message" role="status"></p>
      <div class="dialog-row end"><button data-act="close" class="primary">Done</button></div>
    </div>`;
  document.body.append(back);
  const dialog = back.querySelector<HTMLElement>(".dialog")!;
  const days = dialog.querySelector<HTMLInputElement>('[name="recentDays"]')!;
  const clearRead = dialog.querySelector<HTMLInputElement>('[name="clearRead"]')!;
  const randomStarted = dialog.querySelector<HTMLInputElement>('[name="randomStarted"]')!;
  const showHidden = dialog.querySelector<HTMLInputElement>('[name="showHidden"]')!;
  const hiddenList = dialog.querySelector<HTMLElement>(".hidden-list")!;
  const message = dialog.querySelector<HTMLElement>(".form-message")!;
  days.value = String(settings.recentDays);
  clearRead.checked = settings.clearRead;
  randomStarted.checked = settings.randomStarted;
  showHidden.checked = settings.showHidden;

  // what is hidden, each with a way to put it back: the list is the only place a hidden folder, which has no
  // card while it is hidden, can be brought back from
  function drawHidden() {
    hiddenList.replaceChildren();
    for (const path of settings.hidden) {
      const row = el("div", "dialog-row");
      const name = el("span");
      name.textContent = path;
      const back = el("button");
      back.textContent = "Show again";
      back.onclick = () => {
        save({ hidden: settings.hidden.filter((each) => each !== path) });
      };
      row.append(name, back);
      hiddenList.append(row);
    }
  }
  drawHidden();

  async function save(changes: Partial<LibrarySettings>) {
    settings = cleanLibrary({ ...settings, ...changes });
    changed(settings);
    drawHidden();
    try {
      await api.saveLibrarySettings(settings);
      message.textContent = "";
    } catch (error) {
      message.textContent = refusal(error);
    }
  }

  // a box half typed in is not saved; what was typed is put right once it is left
  days.addEventListener("change", () => {
    if (days.value.trim() === "" || !Number.isFinite(Number(days.value))) {
      days.value = String(settings.recentDays);
      return;
    }
    save({ recentDays: Number(days.value) }).then(() => { days.value = String(settings.recentDays); });
  });
  clearRead.addEventListener("change", () => save({ clearRead: clearRead.checked }));
  randomStarted.addEventListener("change", () => save({ randomStarted: randomStarted.checked }));
  showHidden.addEventListener("change", () => save({ showHidden: showHidden.checked }));
  // not one of the library's settings: it never goes to the server, so each device keeps its own
  const theme = dialog.querySelector<HTMLSelectElement>('[name="theme"]')!;
  theme.value = savedTheme();
  theme.addEventListener("change", () => chooseTheme(theme.value as Theme));

  function close() {
    back.remove();
    window.removeEventListener("keydown", keys);
  }
  const keys = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
  window.addEventListener("keydown", keys);
  back.addEventListener("click", (event) => { if (event.target === back) close(); });
  dialog.querySelector<HTMLButtonElement>('[data-act="close"]')!.onclick = close;
  days.focus();
}
