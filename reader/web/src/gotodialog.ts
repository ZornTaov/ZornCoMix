// the go-to-page box, opened with g: a page number to type or step through, and a strip of small pictures of
// the pages around it, so the page is seen before it is gone to. enter goes there; esc, or a tap outside,
// leaves the reader where it was. the pictures are the pages themselves, drawn small - the same addresses
// the reader fetches, so a page near where it is read is already here - and only the few around the one
// chosen are ever drawn, however long the comic
import { esc } from "./dom";
import { around, gotoStep, typedPage } from "./layout";

export interface GotoPages {
  count: number;
  // the first page on screen, counted from 0
  at: number;
  url(n: number): string;
  // the chapter a page is in, said under the number
  where(n: number): string;
  go(n: number): void;
}

// pages either side of the one chosen
const SIDE = 3;
// how long the choice has to stay put before its pictures are fetched: a held arrow repeats every few tens
// of milliseconds, and each stop on the way would otherwise ask for a handful of whole pages
const SETTLE = 150;
// pictures kept this far from the choice, so stepping back and forth shows them at once
const KEEP = 30;

let open: (() => void) | null = null;

// closed from outside: the comic left while the box was up
export function closeGoto(): void {
  open?.();
}

// typing: opened from the keyboard, so the number is ready to type over. opened by a tap it is not focused,
// or a phone's keyboard would come up over the pages it opened to show - a tap on the box brings it up
export function openGoto(pages: GotoPages, typing = true): void {
  if (open || pages.count < 1) return;
  let chosen = Math.max(0, Math.min(pages.count - 1, pages.at));
  const back = document.createElement("div");
  back.className = "dialog-back";
  back.innerHTML = `
    <div class="dialog goto" role="dialog" aria-modal="true" aria-label="Go to page">
      <div class="goto-preview"><img alt="" draggable="false"></div>
      <div class="goto-strip"></div>
      <div class="dialog-row goto-row">
        <label>Page <input type="text" inputmode="numeric" autocomplete="off" aria-label="Page number"></label>
        <span class="muted">/ ${esc(String(pages.count))}</span>
        <span class="muted goto-where"></span>
      </div>
      <p class="muted goto-keys">← → one page · ↑ ↓ or Shift+← → ten · Enter to go · Esc to stay</p>
      <div class="dialog-row goto-buttons">
        <button data-step="-10" aria-label="Ten pages back">−10</button>
        <button data-step="-1" aria-label="A page back">−1</button>
        <button data-step="1" aria-label="A page on">+1</button>
        <button data-step="10" aria-label="Ten pages on">+10</button>
        <button data-act="go" class="primary">Go</button>
      </div>
    </div>`;
  document.body.append(back);
  const strip = back.querySelector<HTMLElement>(".goto-strip")!;
  const box = back.querySelector<HTMLInputElement>("input")!;
  const where = back.querySelector<HTMLElement>(".goto-where")!;
  // the page chosen, big enough to tell it by - a strip of panels is a sliver in the small row - its own
  // picture of the same address, since one picture cannot be in two places
  const preview = back.querySelector<HTMLImageElement>(".goto-preview img")!;
  preview.onerror = () => preview.classList.add("failed");

  // the places in the strip, made once and filled with whichever pages are around the choice now
  const slots = Array.from({ length: SIDE * 2 + 1 }, (_, i) => {
    const slot = document.createElement("button");
    slot.type = "button";
    slot.tabIndex = -1;
    slot.className = `goto-page${Math.abs(i - SIDE) === SIDE ? " far" : ""}`;
    slot.innerHTML = `<span class="goto-picture"></span><span class="goto-number"></span>`;
    strip.append(slot);
    return slot;
  });

  const pictures = new Map<number, HTMLImageElement>();
  let timer = 0;

  function picture(n: number): HTMLImageElement {
    let img = pictures.get(n);
    if (!img) {
      img = new Image();
      img.decoding = "async";
      img.draggable = false;
      img.alt = "";
      // a page that will not come - a busy archive, or a page that is no picture - keeps just its number
      img.onerror = () => img!.classList.add("failed");
      img.src = pages.url(n);
      pictures.set(n, img);
    }
    return img;
  }

  // the pictures of the pages around the choice, once it has stopped moving; any kept far from it let go
  function fetchAround() {
    for (const n of around(chosen, pages.count, SIDE)) if (n !== null) picture(n);
    for (const n of [...pictures.keys()]) if (Math.abs(n - chosen) > KEEP) pictures.delete(n);
    draw(false);
  }

  function draw(settle = true) {
    around(chosen, pages.count, SIDE).forEach((n, i) => {
      const slot = slots[i];
      const frame = slot.querySelector<HTMLElement>(".goto-picture")!;
      slot.classList.toggle("empty", n === null);
      slot.classList.toggle("chosen", i === SIDE);
      slot.classList.toggle("here", n === pages.at);
      slot.dataset.n = n === null ? "" : String(n);
      slot.querySelector(".goto-number")!.textContent = n === null ? "" : String(n + 1);
      // a picture already fetched is shown straight away; one not yet waits for the choice to settle
      const img = n === null ? undefined : pictures.get(n);
      if (img) { if (img.parentElement !== frame) frame.replaceChildren(img); }
      else frame.replaceChildren();
    });
    // shown as soon as its small picture has been asked for, and empty until then, so it never shows a page
    // other than the one chosen
    const shown = pictures.get(chosen);
    if (!shown) preview.removeAttribute("src");
    else if (preview.getAttribute("src") !== shown.src) {
      preview.classList.remove("failed");
      preview.src = shown.src;
    }
    where.textContent = pages.where(chosen);
    if (settle) {
      window.clearTimeout(timer);
      timer = window.setTimeout(fetchAround, SETTLE);
    }
  }

  function choose(n: number, retype = true) {
    chosen = Math.max(0, Math.min(pages.count - 1, n));
    if (retype) box.value = String(chosen + 1);
    draw();
  }

  const close = () => {
    window.clearTimeout(timer);
    back.remove();
    window.removeEventListener("keydown", pressed, true);
    pictures.clear();
    open = null;
  };
  const finish = () => {
    close();
    pages.go(chosen);
  };

  // caught before anything under the box sees it: esc would otherwise close the reader's menu or leave the
  // comic, and an arrow turn the page. what is typed is left to the box
  const pressed = (event: KeyboardEvent) => {
    let done: (() => void) | null = null;
    if (event.key === "Escape" || event.key === "g" || event.key === "G") done = close;
    else if (event.key === "Enter") done = finish;
    else {
      const step = gotoStep(event.key, event.shiftKey);
      if (step === null) return;
      done = () => choose(chosen + step);
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    done();
  };
  window.addEventListener("keydown", pressed, true);
  // typed: the strip follows each number as it is made; anything not a number leaves the choice as it was
  box.addEventListener("input", () => {
    const n = typedPage(box.value, pages.count);
    if (n !== null) choose(n, false);
  });
  // a picture clicked takes no focus from the box, so typing a number after it still goes into the box
  strip.addEventListener("mousedown", (event) => event.preventDefault());
  strip.addEventListener("click", (event) => {
    const slot = (event.target as Element).closest<HTMLElement>(".goto-page");
    if (!slot?.dataset.n) return;
    const n = Number(slot.dataset.n);
    // a tap on the picture already chosen goes there, as a second tap on a cover opens it
    if (n === chosen) return finish();
    choose(n);
  });
  // the arrows' steps, and enter, for a reader with no keyboard
  for (const button of back.querySelectorAll<HTMLButtonElement>("[data-step]")) {
    button.onclick = () => choose(chosen + Number(button.dataset.step));
    button.addEventListener("mousedown", (event) => event.preventDefault());
  }
  back.querySelector<HTMLButtonElement>('[data-act="go"]')!.onclick = finish;
  back.addEventListener("click", (event) => { if (event.target === back) close(); });
  // a tap on the box is not a tap on the page under it
  back.addEventListener("pointerdown", (event) => event.stopPropagation());

  box.value = String(chosen + 1);
  draw(false);
  // the pages around where the reader is are fetched at once: most are in the browser's cache already
  fetchAround();
  if (typing) {
    box.focus();
    box.select();
  }
  box.addEventListener("focus", () => box.select());
  open = close;
}
