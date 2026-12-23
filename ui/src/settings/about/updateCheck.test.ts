import { describe, expect, it, vi } from "vitest";
import { checkForUpdate, LATEST_RELEASE_API, RELEASES_PAGE } from "./updateCheck";

const releaseUrl = "https://github.com/chinnsenn/bilayer/releases/tag/v0.2.0";
function release(tag_name: unknown, html_url: unknown = releaseUrl) {
  return vi.fn<typeof fetch>().mockResolvedValue(Response.json({ tag_name, html_url }));
}

describe("checkForUpdate", () => {
  it.each([
    ["0.1.0", "v0.2.0", "available", "0.2.0"],
    ["0.1.0", "v0.1.0", "latest", undefined],
    ["0.2.0", "v0.1.0", "latest", undefined],
    ["0.9.0", "v0.10.0", "available", "0.10.0"],
    ["0.10.0", "v0.9.0", "latest", undefined],
    ["0.1.0", "0.1.0+abc", "latest", undefined],
    ["0.1.0", "0.2.0-beta.1", "available", "0.2.0-beta.1"],
  ])("compares %s with %s using SemVer", async (current, tag, status, version) => {
    expect(await checkForUpdate(current, release(tag))).toEqual(
      status === "available" ? { status, version, url: releaseUrl } : { status },
    );
  });

  it("reuses the session result until a manual check forces a new request", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ tag_name: "v97.1.0", html_url: releaseUrl }))
      .mockResolvedValueOnce(Response.json({ tag_name: "v97.2.0", html_url: releaseUrl }));
    vi.stubGlobal("fetch", fetcher);
    try {
      const first = await checkForUpdate("97.0.0");
      expect(await checkForUpdate("97.0.0")).toEqual(first);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(await checkForUpdate("97.0.0", undefined, { force: true })).toEqual({
        status: "available", version: "97.2.0", url: releaseUrl,
      });
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("omits credentials, disables caching, accepts GitHub JSON and limits the request to ten seconds", async () => {
    const fetcher = release("v0.2.0");
    const timeout = vi.spyOn(AbortSignal, "timeout");
    try {
      await checkForUpdate("0.1.0", fetcher);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(fetcher).toHaveBeenCalledWith(LATEST_RELEASE_API, {
        credentials: "omit", cache: "no-store",
        headers: { Accept: "application/vnd.github+json" }, signal: expect.any(AbortSignal),
      });
      expect(timeout).toHaveBeenCalledWith(10_000);
    } finally { timeout.mockRestore(); }
  });

  it.each([404, 500])("returns unavailable for HTTP %s even with a valid newer release body", async (status) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ tag_name: "v9.9.9" }, { status }));
    expect(await checkForUpdate("0.1.0", fetcher)).toEqual({ status: "unavailable" });
  });

  it.each([new Error("offline"), new DOMException("deadline", "TimeoutError")])("contains request errors", async (error) => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(error);
    expect(await checkForUpdate("0.1.0", fetcher)).toEqual({ status: "unavailable" });
  });

  it.each(["invalid", "v0.2", null, 2, {}, []])("rejects invalid tags: %j", async (tag) => {
    expect(await checkForUpdate("0.1.0", release(tag))).toEqual({ status: "unavailable" });
  });
  it.each([null, [], 7, {}, { html_url: releaseUrl }])("rejects malformed release objects: %j", async (body) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body));
    expect(await checkForUpdate("0.1.0", fetcher)).toEqual({ status: "unavailable" });
  });
  it("contains malformed JSON", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("{"));
    expect(await checkForUpdate("0.1.0", fetcher)).toEqual({ status: "unavailable" });
  });
  it.each(["https://example.com/release", "https://github.com.evil/release", "http://github.com/release", "javascript:alert(1)", null, 9])("falls back for unsafe release URLs: %j", async (url) => {
    expect(await checkForUpdate("0.1.0", release("v0.2.0", url))).toEqual({ status: "available", version: "0.2.0", url: RELEASES_PAGE });
  });
  it("falls back when the release link points at another repository", async () => {
    const foreignRepoUrl = "https://github.com/Senn-s-Team/bilayer-releases/releases/tag/v9.9.9";
    expect(await checkForUpdate("0.1.0", release("v9.9.9", foreignRepoUrl))).toEqual({ status: "available", version: "9.9.9", url: RELEASES_PAGE });
  });
});
