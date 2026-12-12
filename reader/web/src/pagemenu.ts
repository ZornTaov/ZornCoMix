// the right-click menu on a page, in the standalone app only: its window turns the engine's own menu off, where
// a browser has one with all of this and more, left alone there. opening a page elsewhere and copying an address
// are done here; a picture copied, and a page sent to another program, are the app's to do (comicreader/handoff.py),
// since a page served over plain http may not put a picture on the clipboard
import type { StandIn } from "./api";
import { el } from "./dom";
import { copyText } from "./info";

type Answer = { said?: string; problem?: string };

interface AppApi {
  send_names(): Promise<string[]>;
  copy_picture(id: string, n: number): Promise<Answer>;
  send_page(name: string, id: string, n: number, title: string): Promise<Answer>;
}

// what pywebview puts in a page it shows. an app older than the reader it opens lacks some of it
declare global {
  interface Window { pywebview?: { api?: Partial<AppApi> } }
}

export interface Target {
  id: string;
  n: number;
  title: string;
  // what the page is or stands in for, or null when the reader could not be asked
  found: StandIn | null;
}

export interface Choice {
  label: string;
  run?: () => void;
  // choices of its own, shown under it once it is pressed
  under?: Choice[];
}

export interface Address {
  label: string;
  url: string;
}

export function inApp(): boolean {
  return "pywebview" in window;
}

// the page an element belongs to: its picture, what plays in its place, or a strip's box round either
export function pageAtElement(at: Element | null): number | null {
  const n = at?.closest<HTMLElement>("[data-n]")?.dataset.n;
  return n === undefined ? null : Number(n);
}

// the addresses a page has, seen from the reader at `here`: the reader open on it, then the thing itself - the
// file behind a stand-in, or where a link goes, rather than the picture drawn for it. a file's ends in its name,
// so the two can be told apart where they are pasted; a reader from before it gave such addresses gives a plain one
export function addresses(here: string, { id, n, found }: Target): Address[] {
  const at = new URL(here);
  const given = [{ label: "Reader page", url: `${at.origin}${at.pathname}#/read/${id}/${n + 1}` }];
  if (found?.kind === "link" && found.address) given.push({ label: "Link", url: found.address });
  else if ((found?.kind === "video" || found?.kind === "flash") && found.url) {
    given.push({ label: found.kind === "video" ? "Video" : "Flash file", url: new URL(found.direct ?? found.url, at).href });
  } else given.push({ label: "Picture", url: new URL(found?.direct ?? `/api/comics/${id}/pages/${n}`, at).href });
  return given;
}

export function choices(target: Target, here: string, api: Partial<AppApi>, sendTo: string[],
                        notify: (text: string) => void): Choice[] {
  const given = addresses(here, target);
  const tell = (asked: Promise<Answer>) => {
    asked.then((answer) => notify(answer.problem ?? answer.said ?? "Done"), (error) => notify(String(error)));
  };
  const made: Choice[] = [
    { label: "Open page in browser", run: () => { window.open(given[0].url, "_blank", "noopener"); } },
  ];
  if (api.copy_picture) {
    made.push({ label: "Copy picture", run: () => {
      notify("Copying…");
      tell(api.copy_picture!(target.id, target.n));
    } });
  }
  made.push({ label: "Copy address", under: given.map(({ label, url }) => ({
    label,
    run: async () => notify(await copyText(url) ? "Address copied" : "The address could not be copied"),
  })) });
  for (const name of api.send_page ? sendTo : []) {
    made.push({ label: `Send to ${name}`, run: () => {
      notify(`Sending to ${name}…`);
      tell(api.send_page!(name, target.id, target.n, target.title));
    } });
  }
  return made;
}

let open: (() => void) | null = null;

export function closePageMenu() {
  open?.();
}

// the menu at (x, y), over `host`. what is behind it takes nothing while it is open: the click that closes it
// is not one that turns the page. closed by a click rather than a press, since an engine that makes up mouse
// events after a finger's tap would send them on to the page if the menu had gone at the press. opened by a finger
// still down, it takes nothing until `lifted`, and a moment more for what the engine makes up from the lifting:
// a click there would be on whichever choice opened under the finger
const SETTLE = 350;

export async function openPageMenu(host: HTMLElement, x: number, y: number, target: Target,
                                   notify: (text: string) => void, lifted?: Promise<void>) {
  closePageMenu();
  let ready = !lifted;
  lifted?.then(() => window.setTimeout(() => { ready = true; }, SETTLE));
  const api = window.pywebview?.api ?? {};
  // asked each time: settings opened in between are the app's to change
  const sendTo = await (api.send_names?.().catch(() => []) ?? []);
  if (!host.isConnected) return;
  closePageMenu();
  const back = el("div", "page-menu-back");
  const menu = el("div", "page-menu");
  menu.setAttribute("role", "menu");

  const close = () => {
    back.remove();
    window.removeEventListener("keydown", pressed, true);
    open = null;
  };
  const button = (choice: Choice): HTMLElement[] => {
    const made = el("button") as HTMLButtonElement;
    made.textContent = choice.label;
    made.setAttribute("role", "menuitem");
    if (!choice.under) {
      made.onclick = () => { close(); choice.run?.(); };
      return [made];
    }
    const under = el("div", "page-menu-under");
    under.hidden = true;
    under.append(...choice.under.flatMap(button));
    made.classList.add("more");
    made.setAttribute("aria-expanded", "false");
    made.onclick = () => {
      under.hidden = !under.hidden;
      made.setAttribute("aria-expanded", String(!under.hidden));
      place();
    };
    return [made, under];
  };
  // kept on the screen: opened near an edge, it goes back from it, again once it has grown
  const place = () => {
    menu.style.left = `${Math.max(4, Math.min(x, host.clientWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, host.clientHeight - menu.offsetHeight - 4))}px`;
  };
  const pressed = (event: KeyboardEvent) => {
    const way = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (event.key !== "Escape" && !way) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!way) return close();
    const shown = [...menu.querySelectorAll("button")].filter((each) => each.offsetParent !== null);
    const at = shown.indexOf(document.activeElement as HTMLButtonElement);
    shown[at < 0 ? (way > 0 ? 0 : shown.length - 1) : (at + way + shown.length) % shown.length]?.focus();
  };

  menu.append(...choices(target, location.href, api, sendTo, notify).flatMap(button));
  back.append(menu);
  // caught on its way down, before the choice under it hears of it
  back.addEventListener("click", (event) => {
    if (!ready) event.stopImmediatePropagation();
    else if (event.target === back) close();
  }, true);
  back.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    // one opened by a finger is left by the engine's own contextmenu for that finger, however late it comes
    if (event.target === back && !lifted) close();
  });
  window.addEventListener("keydown", pressed, true);
  host.append(back);
  place();
  open = close;
}
