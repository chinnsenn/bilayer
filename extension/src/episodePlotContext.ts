// [INPUT]: 已核验 Netflix watch ID 对应的页面剧情线索。
// [OUTPUT]: 单体作品或剧集的一组有界简介和期数。
// [POS]: 主世界、隔离内容脚本与后台之间的可选剧情元数据合同。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

export const NETFLIX_PLOT_CONTEXT = "BILAYER_GET_NETFLIX_PLOT_CONTEXT";
export const MAX_PLOT_CHARACTERS = 600;
export type EpisodePosition = { season: number; episode: number };
export type NetflixPlotMetadata = {
  netflixId: string;
  netflixKind: "series" | "standalone";
  position?: EpisodePosition;
  overview?: string;
  previous?: string;
};

export function episodeNumber(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d{1,5}$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(number) && number > 0 && number <= 10000 ? number : undefined;
}

export function boundPlotText(value: unknown, limit = MAX_PLOT_CHARACTERS): string {
  if (typeof value !== "string" || limit <= 0) return "";
  const text = value.slice(0, 12000).replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ").replace(/\s+/gu, " ").trim();
  if (text.length <= limit) return text;
  let characters = 0, end = 0;
  for (const character of text) {
    if (characters++ === limit) break;
    end += character.length;
  }
  return text.slice(0, end).trimEnd();
}

export function readNetflixPlotContext(value: unknown, watchId: string): NetflixPlotMetadata | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const data = value as Record<string, unknown>;
  const { netflixId, netflixKind } = data;
  if (typeof netflixId !== "string" || !/^\d{1,20}$/.test(netflixId) || !/^\d{1,20}$/.test(watchId)) return undefined;
  if (netflixKind !== "series" && netflixKind !== "standalone" || (netflixKind === "standalone") !== (netflixId === watchId)) return undefined;
  const position = data.position;
  const season = position && typeof position === "object" && "season" in position ? episodeNumber(position.season) : undefined;
  const episode = position && typeof position === "object" && "episode" in position ? episodeNumber(position.episode) : undefined;
  const overview = boundPlotText(data.overview);
  const previous = netflixKind === "series" && season && episode && (episode > 1 || season > 1) ? boundPlotText(data.previous) : "";
  return { netflixId, netflixKind, ...(overview ? { overview } : {}), ...(previous ? { previous } : {}),
    ...(netflixKind === "series" && season && episode ? { position: { season, episode } } : {}) };
}
