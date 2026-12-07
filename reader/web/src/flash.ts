// #/flash/<comic>/<page>: one page's flash file alone, filling the window. it is what the standalone app's
// "Open in browser" opens: the app's webview cannot run Ruffle, the system browser behind it can, and a bare
// .swf there is only downloaded - Firefox's Ruffle extension never takes over a flash file opened directly.
// the reader's own Ruffle plays it here, so no extension is needed at all
import { api } from "./api";
import { el, esc } from "./dom";
import { flashEmbed } from "./media";

export async function openFlash(root: HTMLElement, id: string, n: number): Promise<() => void> {
  const found = await api.standIn(id, n).catch(() => null);
  const box = el("div", "flash-alone");
  const reader = `#/read/${id}/${n + 1}`;
  const say = (html: string) => { box.innerHTML = `<p class="empty">${html}</p>`; };
  root.append(box);
  if (found?.kind !== "flash" || !found.url) {
    say(`This page is not a flash file. <a href="${reader}">Open it in the reader</a>`);
    return () => undefined;
  }
  const url = found.url;
  // what Ruffle cannot play is still the reader's to give: the file itself, for a flash player of its own
  const failed = () => say(`Ruffle could not play this here. <a href="${esc(url)}" download>Download the .swf</a>`
                           + ` or <a href="${reader}">open the page in the reader</a>`);
  const embed = await flashEmbed(url);
  if (!embed) {
    failed();
    return () => undefined;
  }
  box.append(embed.element);
  embed.start(failed);
  // closed, the player goes with its box: Ruffle stops a movie taken off the page
  return () => embed.element.remove();
}
