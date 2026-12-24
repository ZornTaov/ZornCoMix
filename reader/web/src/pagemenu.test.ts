import { afterEach, describe, expect, it, vi } from "vitest";
import { addresses, choices, type Target } from "./pagemenu";

const HERE = "http://my-nas:8082/#/read/ab12/3";
const page = (found: Target["found"] = null): Target => ({ id: "ab12", n: 4, title: "MyComic", found });
const labels = (made: { label: string }[]) => made.map((each) => each.label);

afterEach(() => vi.unstubAllGlobals());

describe("a page's addresses", () => {
  it("are the reader open on it, counted from 1, and its picture, counted from 0", () => {
    expect(addresses(HERE, page())).toEqual([
      { label: "Reader page", url: "http://my-nas:8082/#/read/ab12/5" },
      { label: "Picture", url: "http://my-nas:8082/api/comics/ab12/pages/4" },
    ]);
  });

  it("are the real thing's for a stand-in, not the picture drawn for it", () => {
    const url = "/api/comics/ab12/pages/4/original";
    expect(addresses(HERE, page({ kind: "video", name: "a.mp4", url } as Target["found"]))[1])
      .toEqual({ label: "Video", url: "http://my-nas:8082" + url });
    expect(addresses(HERE, page({ kind: "flash", name: "a.swf", url } as Target["found"]))[1].label).toBe("Flash file");
    expect(addresses(HERE, page({ kind: "link", address: "https://example.com/v/1" } as Target["found"]))[1])
      .toEqual({ label: "Link", url: "https://example.com/v/1" });
  });

  it("end in the file's name where the reader gives one", () => {
    const direct = "/api/comics/ab12/pages/4/strip%201.gif";
    expect(addresses(HERE, page({ kind: null, direct }))[1])
      .toEqual({ label: "Picture", url: "http://my-nas:8082/api/comics/ab12/pages/4/strip%201.gif" });
    const url = "/api/comics/ab12/pages/4/original";
    expect(addresses(HERE, page({ kind: "video", url, direct: url + "/clip.mp4" }))[1].url)
      .toBe("http://my-nas:8082/api/comics/ab12/pages/4/original/clip.mp4");
  });

  it("fall back to the picture where nothing is known to be behind it", () => {
    expect(addresses(HERE, page({ kind: null } as Target["found"]))[1].label).toBe("Picture");
  });
});

describe("the menu's choices", () => {
  const api = {
    copy_picture: vi.fn(async () => ({ said: "Picture copied" })),
    send_page: vi.fn(async () => ({ problem: "Friends failed: no network" })),
  };

  it("send to each program the settings name, and to none when they name none", () => {
    expect(labels(choices(page(), HERE, api, ["Friends", "Editor"], () => {}))).toEqual(
      ["Open page in browser", "Copy picture", "Copy address", "Send to Friends", "Send to Editor"]);
    expect(labels(choices(page(), HERE, api, [], () => {}))).toEqual(
      ["Open page in browser", "Copy picture", "Copy address"]);
  });

  it("leave out what an app older than the reader cannot do", () => {
    expect(labels(choices(page(), HERE, {}, ["Friends"], () => {}))).toEqual(["Open page in browser", "Copy address"]);
  });

  it("say what came of it, a failure as much as a success", async () => {
    const said: string[] = [];
    const made = choices(page(), HERE, api, ["Friends"], (text) => said.push(text));
    made[1].run!();
    made[3].run!();
    await vi.waitFor(() => expect(said).toHaveLength(4));
    expect(said).toEqual(["Copying…", "Sending to Friends…", "Picture copied", "Friends failed: no network"]);
    expect(api.copy_picture).toHaveBeenCalledWith("ab12", 4);
    expect(api.send_page).toHaveBeenCalledWith("Friends", "ab12", 4, "MyComic");
  });

  it("open the reader's page in a window of its own, which the app sends to the browser", () => {
    const open = vi.fn();
    vi.stubGlobal("window", { open });
    choices(page(), HERE, {}, [], () => {})[0].run!();
    expect(open).toHaveBeenCalledWith("http://my-nas:8082/#/read/ab12/5", "_blank", "noopener");
  });
});
