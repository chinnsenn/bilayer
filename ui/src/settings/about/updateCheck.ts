import { clean, gt } from "semver";

export const LATEST_RELEASE_API = "https://api.github.com/repos/chinnsenn/bilayer/releases/latest";
export const RELEASES_PAGE = "https://github.com/chinnsenn/bilayer/releases";

export type UpdateResult =
  | { status: "latest" }
  | { status: "available"; version: string; url: string }
  | { status: "unavailable" };

type CheckOptions = { force?: boolean };

const sessionResults = new Map<string, UpdateResult>();
const inFlight = new Map<string, Promise<UpdateResult>>();
const requestEpoch = new Map<string, number>();

function sessionFetcher(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return fetch(input, init);
}

async function fetchResult(current: string, fetcher: typeof fetch): Promise<UpdateResult> {
  try {
    const response = await fetcher(LATEST_RELEASE_API, {
      credentials: "omit",
      cache: "no-store",
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return { status: "unavailable" };
    const release: unknown = await response.json();
    if (typeof release !== "object" || release === null || !("tag_name" in release) || typeof release.tag_name !== "string") {
      return { status: "unavailable" };
    }
    const version = clean(release.tag_name);
    if (!version) return { status: "unavailable" };
    if (!gt(version, current)) return { status: "latest" };
    const url = "html_url" in release && typeof release.html_url === "string" && release.html_url.startsWith(`${RELEASES_PAGE}/`)
      ? release.html_url : RELEASES_PAGE;
    return { status: "available", version, url };
  } catch {
    return { status: "unavailable" };
  }
}

export async function checkForUpdate(
  current: string,
  fetcher: typeof fetch = sessionFetcher,
  options: CheckOptions = {},
): Promise<UpdateResult> {
  const useSessionCache = fetcher === sessionFetcher;
  const force = options.force === true;
  if (useSessionCache && !force) {
    const cached = sessionResults.get(current);
    if (cached) return cached;
    const pending = inFlight.get(current);
    if (pending) return pending;
  }

  const epoch = (requestEpoch.get(current) ?? 0) + 1;
  requestEpoch.set(current, epoch);
  const request = fetchResult(current, fetcher).then((result) => {
    if (useSessionCache && requestEpoch.get(current) === epoch) sessionResults.set(current, result);
    if (inFlight.get(current) === request) inFlight.delete(current);
    return result;
  });
  if (useSessionCache && !force) inFlight.set(current, request);
  return request;
}
