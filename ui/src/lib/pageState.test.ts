import { describe, expect, it } from "vitest";
import { mediaIdOf } from "./pageState";
import type { PageState } from "./runtime";

const netflix: PageState = {
  siteId: "netflix",
  url: "https://www.netflix.com/watch/42",
  contextKey: "netflix:42",
  mediaId: "netflix:42",
};
const bilibili: PageState = {
  siteId: "bilibili",
  url: "https://www.bilibili.com/video/BV1TEST00001/?p=2",
  contextKey: "bilibili:BV1TEST00001:p:2",
  mediaId: "bilibili:BV1TEST00001:99887767",
};

describe("媒体状态核验", () => {
  it("接受与真实播放路由一致的规范媒体", () => {
    expect(mediaIdOf(netflix)).toBe("netflix:42");
    expect(mediaIdOf(bilibili)).toBe("bilibili:BV1TEST00001:99887767");
  });

  it("拒绝旧路由、跨站与跨片的迟到状态", () => {
    expect(mediaIdOf({ ...netflix, contextKey: "netflix:43" })).toBe("");
    expect(mediaIdOf({ ...netflix, siteId: "youtube" })).toBe("");
    expect(mediaIdOf({ ...netflix, mediaId: "netflix:43" })).toBe("");
    expect(mediaIdOf({ ...bilibili, contextKey: "bilibili:BV1TEST00001:p:1" })).toBe("");
  });

  it("Bilibili 的原生路由不能授权任意字符串或其他视频缓存", () => {
    for (const mediaId of ["private:all", "bilibili:BV1TEST00001:", "bilibili:BV1TEST00002:99887767"]) {
      expect(mediaIdOf({ ...bilibili, mediaId })).toBe("");
    }
  });

  it("av 路由只接受后台证明的 Bilibili 规范身份", () => {
    const av = { ...bilibili, url: "https://www.bilibili.com/video/av123", contextKey: "bilibili:av123:p:1" };
    expect(mediaIdOf(av)).toBe("bilibili:BV1TEST00001:99887767");
    expect(mediaIdOf({ ...av, mediaId: "netflix:42" })).toBe("");
    expect(mediaIdOf({ ...av, mediaId: "bilibili:av123:99887767" })).toBe("");
    expect(mediaIdOf({ ...av, mediaId: "" })).toBe("");
  });
});
