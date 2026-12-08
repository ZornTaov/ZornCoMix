import { describe, expect, it, vi } from "vitest";
import { flashAlone, latch, videoEmbed, vimeoEmbed, youtubeEmbed } from "./media";

describe("flash alone", () => {
  it("counts the page from 1 and carries the swf's full address", () => {
    const swf = "/api/comics/ab12/pages/4/original";
    const made = flashAlone("http://127.0.0.1:8082/#/read/ab12/5", "ab12", 4, swf);
    expect(made).toBe("http://127.0.0.1:8082/#/flash/ab12/5?swf="
                      + encodeURIComponent("http://127.0.0.1:8082/api/comics/ab12/pages/4/original"));
    expect(new URLSearchParams(made.split("?")[1]).get("swf")).toBe("http://127.0.0.1:8082" + swf);
  });

  it("keeps the folder a reader is served from", () => {
    expect(flashAlone("https://example.com/reader/?x=1#/read/ab12", "ab12", 0, "/api/comics/ab12/pages/0/original"))
      .toMatch(/^https:\/\/example\.com\/reader\/#\/flash\/ab12\/1\?swf=/);
  });
});

describe("youtube", () => {
  it("embeds a video however the note links it", () => {
    const id = "xJytGuN4mDg";
    for (const address of [
      `https://www.youtube.com/embed/${id}?feature=oembed`,
      `https://www.youtube.com/watch?v=${id}`,
      `https://youtube.com/watch?feature=share&v=${id}&t=10`,
      `https://youtu.be/${id}`,
      `https://www.youtube.com/shorts/${id}`,
    ]) {
      expect(youtubeEmbed(address)).toBe(`https://www.youtube.com/embed/${id}`);
    }
  });

  it("leaves any other link alone", () => {
    expect(youtubeEmbed("https://example.com/watch?v=xJytGuN4mDg")).toBeNull();
    expect(youtubeEmbed("https://www.youtube.com/channel/somebody")).toBeNull();
  });
});

describe("vimeo", () => {
  it("embeds a video however the note links it", () => {
    for (const address of [
      "https://vimeo.com/123456789",
      "https://www.vimeo.com/123456789?share=copy",
      "https://player.vimeo.com/video/123456789",
      "https://vimeo.com/channels/staffpicks/123456789",
      "https://vimeo.com/groups/animation/videos/123456789",
      "https://vimeo.com/showcase/7654321/video/123456789",
    ]) {
      expect(vimeoEmbed(address)).toBe("https://player.vimeo.com/video/123456789");
    }
  });

  it("keeps an unlisted video's hash, which the player needs", () => {
    for (const address of [
      "https://vimeo.com/123456789/abcdef0123",
      "https://player.vimeo.com/video/123456789?h=abcdef0123&badge=0",
      "https://player.vimeo.com/video/123456789?badge=0&h=abcdef0123",
    ]) {
      expect(vimeoEmbed(address)).toBe("https://player.vimeo.com/video/123456789?h=abcdef0123");
    }
  });

  it("leaves any other link alone", () => {
    expect(vimeoEmbed("https://example.com/123456789")).toBeNull();
    expect(vimeoEmbed("https://vimeo.com/somebody")).toBeNull();
    expect(vimeoEmbed("https://vimeo.com/123456789extra")).toBeNull();
  });

  it("is one of the sites a note's video can come from", () => {
    expect(videoEmbed("https://youtu.be/xJytGuN4mDg")).toBe("https://www.youtube.com/embed/xJytGuN4mDg");
    expect(videoEmbed("https://vimeo.com/123456789")).toBe("https://player.vimeo.com/video/123456789");
    expect(videoEmbed("https://example.com/")).toBeNull();
  });
});

describe("a page that will not play", () => {
  it("is told once it has started, if it failed before", () => {
    // a video that cannot be read says so as its src is set, before it is on the page
    const outcome = latch();
    const failed = vi.fn();
    outcome.fail();
    expect(failed).not.toHaveBeenCalled();
    outcome.start(failed);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("is told when it fails after it has started, and only once", () => {
    const outcome = latch();
    const failed = vi.fn();
    outcome.start(failed);
    expect(failed).not.toHaveBeenCalled();
    outcome.fail();
    outcome.fail();
    expect(failed).toHaveBeenCalledTimes(1);
  });
});
