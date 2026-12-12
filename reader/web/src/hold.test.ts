import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachHold, HOLD, type Hold } from "./hold";

let target: EventTarget;
let hold: Hold;
let held: [number, number][];
let lifted: boolean;
let clock: number;

const send = (type: string, fingers: [number, number][]) => {
  const event = new Event(type, { cancelable: true });
  Object.defineProperty(event, "touches", { value: fingers.map(([clientX, clientY]) => ({ clientX, clientY })) });
  target.dispatchEvent(event);
  return event;
};
const wait = (ms: number) => {
  clock += ms;
  vi.advanceTimersByTime(ms);
};

beforeEach(() => {
  clock = 1000;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("window", globalThis);
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  target = new EventTarget();
  held = [];
  lifted = false;
  hold = attachHold(target as HTMLElement, (x, y, up) => {
    held.push([x, y]);
    up.then(() => { lifted = true; });
  });
});
afterEach(() => {
  hold.detach();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a finger held on a page", () => {
  it("is told while it is still down, and again once it lifts", async () => {
    send("touchstart", [[100, 50]]);
    wait(HOLD - 1);
    expect(held).toEqual([]);
    wait(1);
    expect(held).toEqual([[100, 50]]);
    await Promise.resolve();
    expect(lifted).toBe(false);
    // neither moving on nor lifting reaches the page as a drag or a click
    expect(send("touchmove", [[160, 50]]).defaultPrevented).toBe(true);
    expect(send("touchend", []).defaultPrevented).toBe(true);
    await Promise.resolve();
    expect(lifted).toBe(true);
  });

  it("is no hold when it lifts first, slides away, or is joined by another", () => {
    send("touchstart", [[100, 50]]);
    wait(HOLD / 2);
    expect(send("touchend", []).defaultPrevented).toBe(false);
    wait(HOLD);
    send("touchstart", [[100, 50]]);
    expect(send("touchmove", [[100, 80]]).defaultPrevented).toBe(false);
    wait(HOLD);
    send("touchend", []);
    send("touchstart", [[100, 50]]);
    send("touchstart", [[100, 50], [200, 50]]);
    wait(HOLD);
    expect(held).toEqual([]);
  });

  it("stays one through the small wander of a finger held still", () => {
    send("touchstart", [[100, 50]]);
    send("touchmove", [[104, 53]]);
    wait(HOLD);
    expect(held).toEqual([[100, 50]]);
  });

  it("is known from a mouse's right click, which comes with no finger about", () => {
    expect(hold.touching()).toBe(false);
    send("touchstart", [[100, 50]]);
    expect(hold.touching()).toBe(true);
    send("touchend", []);
    wait(300);
    expect(hold.touching()).toBe(true);
    wait(1000);
    expect(hold.touching()).toBe(false);
  });
});
