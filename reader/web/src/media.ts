// a page that is not a picture, shown as what it is: a video plays where the page is, a note naming a
// YouTube or Vimeo video embeds it, and flash runs in Ruffle. anything else keeps the stand-in picture, with a button
// to open the link - and so does any of those that turns out not to play after all.
import type { StandIn } from "./api";

// the YouTube video an address names, in any of the shapes a site links one, as the address to embed it.
// youtube.com itself, not its no-cookie host: that one hides the viewer's own sign-in from the player on
// purpose, and YouTube now answers an anonymous embedded viewer with "sign in to confirm you're not a bot" -
// which signing in cannot satisfy, since the player still will not see it
export function youtubeEmbed(address: string): string | null {
  const found = address.match(/(?:youtube(?:-nocookie)?\.com\/(?:embed\/|shorts\/|v\/|watch\?(?:[^#]*&)?v=)|youtu\.be\/)([\w-]{11})/);
  return found ? `https://www.youtube.com/embed/${found[1]}` : null;
}

// the Vimeo video an address names, as the address of its player. an unlisted video's address carries a
// second part - vimeo.com/ID/HASH, or the player's ?h=HASH - without which the player says the video does
// not exist, so it is kept. a video met inside a channel, group or showcase is the same video by its number
export function vimeoEmbed(address: string): string | null {
  const page = address.match(/^https?:\/\/(?:www\.)?vimeo\.com\/(?:channels\/[\w-]+\/|groups\/[\w-]+\/videos\/|(?:showcase|album)\/\d+\/video\/)?(\d+)(?:\/([\da-f]+))?(?:[/?#]|$)/);
  const player = page ? null : address.match(/^https?:\/\/player\.vimeo\.com\/video\/(\d+)(?:\?(?:[^#]*&)?h=([\da-f]+))?/);
  const found = page ?? player;
  if (!found) return null;
  return `https://player.vimeo.com/video/${found[1]}` + (found[2] ? `?h=${found[2]}` : "");
}

// the address of a page's flash alone (#/flash, flash.ts), seen from the reader at `here`. it carries the swf's
// own full address as ?swf=, so a window handed it - the standalone app's, which gives flash to a player of its
// own - takes the file from there rather than rebuilding the api's address from a page counted from 1
export function flashAlone(here: string, id: string, n: number, swf: string): string {
  const at = new URL(here);
  return `${at.origin}${at.pathname}#/flash/${id}/${n + 1}?swf=${encodeURIComponent(new URL(swf, at).href)}`;
}

// the player for a note's address, from whichever video site it names
export function videoEmbed(address: string): string | null {
  return youtubeEmbed(address) ?? vimeoEmbed(address);
}

// Ruffle, the flash player written for browsers (MIT/Apache), served from beside the page so it works with
// no internet - copied there by copy-ruffle.mjs at build time - and fetched only the first time a flash page
// is opened, since it is several megabytes the rest of the page never needs
const RUFFLE = "/ruffle/ruffle.js";
let ruffle: Promise<RufflePlayerApi> | null = null;

interface RufflePlayerApi {
  newest(): { createPlayer(): HTMLElement & { load(options: object): Promise<void> } };
}

declare global {
  interface Window { RufflePlayer?: RufflePlayerApi & { config?: object } }
}

function loadRuffle(): Promise<RufflePlayerApi> {
  if (!ruffle) {
    ruffle = new Promise((resolve, reject) => {
      window.RufflePlayer = Object.assign(window.RufflePlayer ?? {}, {
        config: { publicPath: "/ruffle/", autoplay: "on", unmuteOverlay: "visible", letterbox: "on",
                  splashScreen: false, contextMenu: "rightClickOnly" } }) as never;
      const script = document.createElement("script");
      script.src = RUFFLE;
      script.onload = () => window.RufflePlayer?.newest ? resolve(window.RufflePlayer) : reject(new Error("no Ruffle"));
      script.onerror = () => { ruffle = null; reject(new Error("could not fetch Ruffle")); };
      document.head.append(script);
    });
  }
  return ruffle;
}

interface Shape {
  width: number;
  height: number;
}

export interface Embed {
  element: HTMLElement;
  // run once the element is on the page: Ruffle will not load into an element that is not. failed is told
  // when the real thing turns out not to play after all, so the page can go back to its stand-in
  start(failed: () => void): void;
}

// a failure that can come before start is given its callback - a video that cannot be read says so as soon
// as its src is set, before it is on the page - or after it; either way the callback is told once
export function latch() {
  let told: (() => void) | null = null;
  let fell = false;
  return {
    fail: () => {
      if (fell) return;
      fell = true;
      told?.();
    },
    start: (failed: () => void) => {
      told = failed;
      if (fell) failed();
    },
  };
}

// a video site's player has said nothing at all by now: the frame never loaded, or the player never started.
// players take about ten seconds to speak on an old armv7 laptop, so this leaves room
const SILENT_MS = 30_000;

// the embedded players being listened to. one listener for them all (adding it again is a no-op), each
// message matched to its frame by where it came from, rather than one listener per page ever shown
const watched = new Set<{ frame: HTMLIFrameElement; site: string; heard: (said: Record<string, unknown>) => void }>();

function listen(event: MessageEvent) {
  for (const each of [...watched]) {
    // a frame turned away from is not heard from again
    if (!each.frame.isConnected) {
      watched.delete(each);
      continue;
    }
    if (event.source !== each.frame.contentWindow || event.origin !== each.site) continue;
    let said: unknown = event.data;
    if (typeof said === "string") {
      try { said = JSON.parse(said); } catch { return; }
    }
    if (said && typeof said === "object") each.heard(said as Record<string, unknown>);
    return;
  }
}

// a video site's player, listened to for its own word that the video will not play: YouTube's onError
// (gone, private, or not allowed to be embedded - when opening it on YouTube is the way to see it) and
// Vimeo's error. YouTube says onReady even for a video that does not exist, then the error, so ready is not
// taken to mean it plays; it only shows the player is there. the messages are what each site's own API
// script sends and is sent, seen from both players
function watchPlayer(frame: HTMLIFrameElement, embed: string): Embed {
  const site = new URL(embed).origin;
  const youtube = site === "https://www.youtube.com";
  frame.src = youtube ? embed + (embed.includes("?") ? "&" : "?") + "enablejsapi=1&origin=" + encodeURIComponent(location.origin)
                      : embed;
  const outcome = latch();
  let silence: number | undefined;
  const entry = {
    frame, site,
    heard: (said: Record<string, unknown>) => {
      window.clearTimeout(silence);
      if (said.event === "onError" || said.event === "error") {
        watched.delete(entry);
        outcome.fail();
      }
    },
  };
  frame.addEventListener("load", () => {
    const send = (message: object) => frame.contentWindow?.postMessage(JSON.stringify(message), site);
    if (youtube) {
      send({ event: "listening", id: "page", channel: "widget" });
      send({ event: "command", func: "addEventListener", args: ["onError"], id: "page", channel: "widget" });
    } else {
      send({ method: "addEventListener", value: "error" });
      send({ method: "ping" });
    }
  });
  return {
    element: frame,
    // listened to only once it is on the page, which is when it starts loading: a frame made for a page
    // scrolled away before it was put in is never started, and so never kept here
    start: (failed) => {
      window.addEventListener("message", listen);
      watched.add(entry);
      outcome.start(failed);
      silence = window.setTimeout(() => {
        watched.delete(entry);
        if (frame.isConnected) outcome.fail();
      }, SILENT_MS);
    },
  };
}

// WebKitGTK clears a video while it seeks, on a slow machine for a moment each time - every press of a seeking
// key. the last frame it settled on is held behind it on a canvas, showing through while it is clear. a canvas,
// not the video's background: a picture set as a background is decoded first, and on that machine the video
// cleared before it was - a tap showed the bare background, a held key a frame from some seeks back. behind,
// not over: whatever the video draws covers it, so the new frame is never hidden, however late the canvas goes.
// it is fixed at the video's place on screen, inside the reader's own box and below everything in it
// (.video-still): over the reading background the reader paints, under its pages, however the video is laid out
// (a spread, zoomed, a strip). under the whole page it was under that background too, and never showed. the
// video's own background is clear (.embed-video). an engine that never clears the video never shows it. tried
// out on the armv7 laptop in a page of its own before it came here (2026-12-08)
const holders = new WeakMap<HTMLVideoElement, () => void>();

function holdWhileSeeking(video: HTMLVideoElement) {
  const still = document.createElement("canvas");
  still.className = "video-still";
  let held = false;
  let lifting = 0;
  // the frame the video shows now. at a seek's start that is still the last settled one: the engine clears it
  // only after. copied at the size it is shown, never bigger: getting a frame out of WebKitGTK's player took
  // ~90 ms on that laptop whatever the size, but there is no use paying for pixels no one sees
  const grab = () => {
    if (!video.videoWidth) return;
    try {
      const at = video.getBoundingClientRect();
      const scale = Math.min(1, (at.width * devicePixelRatio) / video.videoWidth,
                             (at.height * devicePixelRatio) / video.videoHeight);
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));
      if (still.width !== width) still.width = width;
      if (still.height !== height) still.height = height;
      still.getContext("2d")?.drawImage(video, 0, 0, width, height);
      held = true;
    } catch {
      // a frame the engine will not hand over: it clears as before
      held = false;
    }
  };
  const hold = () => {
    window.clearTimeout(lifting);
    // a seek while the frame is already held keeps it
    if (!still.isConnected) grab();
    if (!held || !video.isConnected) return;
    // placed again each time: a strip may have been scrolled since
    const at = video.getBoundingClientRect();
    still.style.left = `${at.left}px`;
    still.style.top = `${at.top}px`;
    still.style.width = `${at.width}px`;
    still.style.height = `${at.height}px`;
    if (!still.isConnected) (video.closest(".reader") ?? document.body).prepend(still);
  };
  // a key's seek holds the frame before it asks (seekVideo): "seeking" comes a task after the seek has begun,
  // and by then the first seek of a run had already cleared the video. this is for a seek on the video's own bar
  holders.set(video, hold);
  video.addEventListener("seeking", hold);
  video.addEventListener("seeked", () => {
    // the new frame is already there to copy at a seek's end: a key held down, one seek after another, shows
    // each in turn rather than the frame from before the first
    if (still.isConnected) grab();
    // gone a while after the last seek. being behind, it can stay as long as it likes; it only must not be
    // left where the video was once the page has moved on
    window.clearTimeout(lifting);
    lifting = window.setTimeout(() => still.remove(), 1000);
  });
}

// a seek by a key, one at a time. a seek started while one is under way cancels it, and a held key repeats every
// ~40 ms where a seek took 0.2-0.9 s on the armv7 laptop: none ever finished, and the video stayed clear until
// the key was let go. so a press during a seek waits for it - only the latest press, not a sum of them, which
// piled up and left the picture trailing behind, worst on turning back - and goes the moment the seek ends,
// rather than at the key's next repeat
const waiting = new WeakMap<HTMLVideoElement, number | null>();

export function seekVideo(video: HTMLVideoElement, by: number) {
  if (!waiting.has(video)) {
    waiting.set(video, null);
    // after holdWhileSeeking's own, so the frame a seek ended on is held before the next seek clears it
    video.addEventListener("seeked", () => {
      const next = waiting.get(video);
      if (next == null) return;
      waiting.set(video, null);
      seekVideo(video, next);
    });
  }
  if (video.seeking) return void waiting.set(video, by);
  holders.get(video)?.();
  const end = Number.isFinite(video.duration) ? video.duration : Infinity;
  video.currentTime = Math.min(end, Math.max(0, video.currentTime + by));
}

// the element to show in the page's place, or null to keep the stand-in picture
export async function embedFor(found: StandIn): Promise<Embed | null> {
  if (found.kind === "video" && found.url) {
    const video = document.createElement("video");
    video.className = "embed embed-video";
    // a video this browser cannot read - a codec it has no decoder for, or one its decoder fails on - says so
    // with an error, rather than leaving a player that will not play
    const outcome = latch();
    video.addEventListener("error", outcome.fail);
    video.src = found.url;
    video.controls = true;
    video.playsInline = true;
    video.preload = "metadata";
    // a video pressed takes the keys (reader.ts: the arrows seek it). WebKit does not focus a video when it is
    // clicked, as Chrome does: it focuses the nearest thing it can instead - in the scrolled view the strip,
    // whose arrows then turned the page, until a few more clicks happened to land on the video's own controls.
    // focusable, and focused by hand, it is the same in every engine
    video.tabIndex = -1;
    const take = () => { if (document.activeElement !== video) video.focus({ preventScroll: true }); };
    video.addEventListener("pointerdown", take);
    video.addEventListener("click", take);
    // space plays and pauses on its press (reader.ts); Chrome's own controls then acted on its release too,
    // so one press played and paused again
    const spaceUp = (event: KeyboardEvent) => { if (event.key === " ") event.preventDefault(); };
    video.addEventListener("keyup", spaceUp);
    video.addEventListener("keypress", spaceUp);
    holdWhileSeeking(video);
    return { element: video, start: outcome.start };
  }
  if (found.kind === "link" && found.address) {
    const embed = videoEmbed(found.address);
    if (!embed) return null;
    const frame = document.createElement("iframe");
    frame.className = "embed embed-wide";
    frame.title = found.title || "Video";
    frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    return watchPlayer(frame, embed);
  }
  if (found.kind === "flash" && found.url) return flashEmbed(found.url);
  return null;
}

// a flash file in Ruffle, or null when Ruffle itself could not be fetched. a page's own and the flash page
// alone (flash.ts) both play it this way
export async function flashEmbed(url: string): Promise<Embed | null> {
  try {
    const api = await loadRuffle();
    const holder = document.createElement("div");
    holder.className = "embed embed-flash";
    const player = api.newest().createPlayer();
    holder.append(player);
    // the box takes the movie's own shape once Ruffle has read it: a flash comic is often a wide strip,
    // which a screen-shaped box would bury in black
    player.addEventListener("loadedmetadata", () => {
      const handle = player as unknown as { ruffle?: () => { metadata?: Shape }; metadata?: Shape };
      const shape = handle.ruffle?.().metadata ?? handle.metadata;
      if (shape?.width && shape?.height) holder.style.setProperty("--aspect", String(shape.width / shape.height));
    });
    // a load that fails goes back to the stand-in picture rather than leaving Ruffle's "something went wrong"
    // in its place: Ruffle's build for engines without the newer WebAssembly extensions - 32-bit ARM WebKit
    // gets it - starts, then fails every movie it is given
    return { element: holder, start: (failed) => { player.load({ url }).catch(failed); } };
  } catch {
    return null;
  }
}
