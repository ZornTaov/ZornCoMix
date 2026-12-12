import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachGestures, type GestureHandlers } from "./gestures";

// the tests run with no page: a bare event target stands in for the strip, and events are plain ones carrying
// the fields the gestures read, sent in the order each engine was seen to send them
let clock = 0;
let target: EventTarget & { setPointerCapture(id: number): void; clientWidth: number; clientHeight: number };
let taps: [number, number][];
let doubleTaps: [number, number][];
let detach: () => void;

const send = (type: string, fields: Record<string, unknown> = {}) => {
  const event = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries(fields)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
};
const finger = (x: number, y: number) => ({ clientX: x, clientY: y });
const pointer = (type: string, pointerType: string, x: number, y: number, buttons: number) =>
  send(type, { pointerId: pointerType === "mouse" ? 1 : 7, pointerType, button: 0, buttons,
               clientX: x, clientY: y, offsetX: x, offsetY: y });
const touchStart = (x: number, y: number) => send("touchstart", { touches: [finger(x, y)], changedTouches: [finger(x, y)] });
const touchMove = (x: number, y: number) => send("touchmove", { touches: [finger(x, y)], changedTouches: [finger(x, y)] });
const touchEnd = (x: number, y: number) => send("touchend", { touches: [], changedTouches: [finger(x, y)] });

beforeEach(() => {
  clock = 1000;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("window", globalThis);
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  target = Object.assign(new EventTarget(), { setPointerCapture() {}, clientWidth: 900, clientHeight: 600 });
  taps = [];
  doubleTaps = [];
  const on: GestureHandlers = {
    tap: (x, y) => { taps.push([x, y]); },
    doubleTap: (x, y) => { doubleTaps.push([x, y]); },
    middle: (x) => x > 300 && x < 600,
    scale: () => 1,
    start() {}, swipe() {}, drag() {}, pan() {}, pinch() {}, pinchEnd() {},
  };
  detach = attachGestures(target as unknown as HTMLElement, on, true);
});
afterEach(() => {
  detach();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// webkitgtk: touches, then mouse events made up once the finger lifts, and no pointer for the finger
const webkitTap = (x: number, y: number, stray = false) => {
  touchStart(x, y);
  touchEnd(x, y);
  // the first tap on the strip also brings a buttonless mouse pointer that never gets its pointerup
  if (stray) pointer("pointerdown", "mouse", x, y, 0);
};

// chrome and firefox: the finger as a touch pointer, its touches alongside
const pointerTap = (x: number, y: number) => {
  pointer("pointerdown", "touch", x, y, 1);
  touchStart(x, y);
  pointer("pointerup", "touch", x, y, 0);
  touchEnd(x, y);
};

describe("taps by touch", () => {
  it("are read from touches where the engine sends no pointers for a finger", () => {
    webkitTap(100, 50);
    clock += 1000;
    webkitTap(800, 50);
    expect(taps).toEqual([[100, 50], [800, 50]]);
  });

  it("are not blocked by a stray buttonless mouse pointer that never lifts", () => {
    webkitTap(100, 50, true);
    clock += 1000;
    // a touchpad click after it, as pointers: still a tap, not taken for a second finger
    pointer("pointerdown", "mouse", 800, 50, 1);
    pointer("pointerup", "mouse", 800, 50, 0);
    expect(taps).toEqual([[100, 50], [800, 50]]);
  });

  it("are not read from a finger held down, which asks for a menu", () => {
    touchStart(100, 50);
    clock += 600;
    touchEnd(100, 50);
    pointer("pointerdown", "mouse", 100, 50, 1);
    pointer("pointerup", "mouse", 100, 50, 0);
    expect(taps).toEqual([]);
    pointer("pointerdown", "touch", 100, 50, 1);
    clock += 600;
    pointer("pointerup", "touch", 100, 50, 0);
    expect(taps).toEqual([]);
  });

  it("are not read from the right mouse button", () => {
    const right = { pointerId: 1, pointerType: "mouse", button: 2, clientX: 800, clientY: 50, offsetX: 800, offsetY: 50 };
    send("pointerdown", { ...right, buttons: 2 });
    send("pointerup", { ...right, buttons: 0 });
    expect(taps).toEqual([]);
    // and the left one is as it was
    pointer("pointerdown", "mouse", 800, 50, 1);
    pointer("pointerup", "mouse", 800, 50, 0);
    expect(taps).toEqual([[800, 50]]);
  });

  it("are not counted again by the mouse events made up from them", () => {
    webkitTap(100, 50);
    pointer("pointerdown", "mouse", 100, 50, 1);
    pointer("pointerup", "mouse", 100, 50, 0);
    expect(taps).toEqual([[100, 50]]);
  });

  it("are counted once where the engine sends the finger as pointers too", () => {
    pointerTap(100, 50);
    clock += 1000;
    pointerTap(800, 50);
    expect(taps).toEqual([[100, 50], [800, 50]]);
  });

  it("double tap in the middle from touches alone", () => {
    webkitTap(450, 300);
    clock += 150;
    webkitTap(452, 301);
    vi.runAllTimers();
    expect(doubleTaps).toEqual([[452, 301]]);
    expect(taps).toEqual([]);
  });

  it("a single tap in the middle waits, then taps", () => {
    webkitTap(450, 300);
    expect(taps).toEqual([]);
    vi.runAllTimers();
    expect(taps).toEqual([[450, 300]]);
  });

  it("a finger slid away and back is a scroll, not a tap", () => {
    touchStart(100, 50);
    touchMove(100, 120);
    touchMove(101, 51);
    touchEnd(101, 51);
    expect(taps).toEqual([]);
  });

  it("a second finger makes it no tap, whichever lifts first", () => {
    touchStart(100, 50);
    send("touchstart", { touches: [finger(100, 50), finger(200, 80)], changedTouches: [finger(200, 80)] });
    send("touchend", { touches: [finger(100, 50)], changedTouches: [finger(200, 80)] });
    touchEnd(100, 50);
    expect(taps).toEqual([]);
  });
});
