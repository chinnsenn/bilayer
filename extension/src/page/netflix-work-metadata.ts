// [INPUT]: 当前 watch ID、播放器 getter 与 app 状态中的媒体模型。
// [OUTPUT]: 经当前媒体身份核验的作品线索，以及仅显式请求时返回的简介与期数。
// [POS]: 主世界桥的有界作品元数据读取，不猜测 watch ID、不发网络请求。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import { asRecord, collectObjects, safeCall } from "./netflix-bridge-discovery";
import { boundPlotText, episodeNumber, type EpisodePosition, type NetflixPlotMetadata } from "../episodePlotContext";

export interface NetflixWorkMetadata {
  netflixId: string;
  netflixKind: "series" | "standalone";
  title?: string;
  titles?: string[];
  year?: number;
  originalLanguage?: string;
  seasonCount?: number;
  episodeCount?: number;
  plot?: NetflixPlotMetadata;
}

type MetadataRecord = Record<string, unknown>;

function synopsis(record: MetadataRecord | null): string {
  const value = record?.synopsis ?? record?.shortSynopsis ?? record?.overview;
  return boundPlotText(asRecord(value)?.value ?? value);
}

function episodeIds(record: MetadataRecord): unknown[] {
  return [record.id, record.episodeId, record.videoId, record.movieId].filter(id => id != null);
}

function matchesEpisode(record: MetadataRecord, watchId: string): boolean {
  const ids = episodeIds(record);
  return ids.length > 0 && ids.every(id => (typeof id === "number" || typeof id === "string") && String(id) === watchId);
}

function readEpisodePlot(current: MetadataRecord, work: MetadataRecord | null, watchId: string): Pick<NetflixPlotMetadata, "position" | "previous"> {
  const verified = [current, asRecord(work?.currentEpisode)].filter((row): row is MetadataRecord => row !== null && matchesEpisode(row, watchId));
  const positions: EpisodePosition[] = [];
  for (const row of verified) {
    const season = episodeNumber(row.seasonNumber ?? row.season);
    const episode = episodeNumber(row.episodeNumber ?? row.episode ?? row.seq);
    if (season && episode) positions.push({ season, episode });
  }
  const seasons = new Map<number, Array<{ episode: number; row: MetadataRecord }>>();
  if (Array.isArray(work?.seasons) && work.seasons.length <= 64) for (const rawSeason of work.seasons) {
    const row = asRecord(rawSeason);
    const season = episodeNumber(row?.seasonNumber ?? row?.number ?? row?.seq);
    if (!season || !Array.isArray(row?.episodes) || row.episodes.length > 250) continue;
    const episodes: Array<{ episode: number; row: MetadataRecord }> = [];
    for (const rawEpisode of row.episodes) {
      const row = asRecord(rawEpisode);
      if (!row) continue;
      const episode = episodeNumber(row.episodeNumber ?? row.number ?? row.seq);
      if (!episode) continue;
      episodes.push({ episode, row });
      if (matchesEpisode(row, watchId)) positions.push({ season, episode });
    }
    const previous = seasons.get(season);
    seasons.set(season, previous ? [] : episodes);
  }
  const position = positions[0];
  if (!position || positions.some(other => other.season !== position.season || other.episode !== position.episode)) return {};
  const { season, episode } = position;
  const earlierRows = seasons.get(episode > 1 ? season : season - 1) ?? [];
  const predecessor = episode > 1 ? episode - 1 : earlierRows.reduce((highest, candidate) => Math.max(highest, candidate.episode), 0);
  const preceding = earlierRows.filter(candidate => candidate.episode === predecessor);
  const previous = preceding.length === 1 && !episodeIds(preceding[0]!.row).some(id => String(id) === watchId)
    ? synopsis(preceding[0]!.row) : "";
  return { position, ...(previous ? { previous } : {}) };
}

/** 剧集必须有不同于单集的父 ID；仅明确单体类型可使用已核验的 watch ID。 */
export function readNetflixWorkMetadata(value: unknown, watchId: string, contextBound = false, includePlot = false): NetflixWorkMetadata | null {
  function fromRecord(raw: unknown, bound = false): NetflixWorkMetadata | null {
    const outer = asRecord(raw);
    if (!outer) return null;
    const record = asRecord(outer.value) ?? outer;
    const summary = asRecord(asRecord(record.summary)?.value) ?? asRecord(record.summary);
    const episodeId = record.videoId ?? record.movieId ?? record.episodeId ?? summary?.id ?? record.id;
    if (episodeId != null && String(episodeId) !== watchId) return null;
    if (episodeId == null && !bound) return null;
    const parent = asRecord(record.parentVideo);
    const parentSummary = asRecord(asRecord(parent?.summary)?.value) ?? asRecord(parent?.summary);
    const parentType = parent?.type ?? parentSummary?.type;
    const series = asRecord(record.series) ?? asRecord(record.show)
      ?? (parentType === "show" || parentType === "series" ? parent : null);
    const seriesSummary = asRecord(asRecord(series?.summary)?.value) ?? asRecord(series?.summary);
    const rawId = record.seriesId ?? record.showId ?? series?.id ?? series?.videoId ?? seriesSummary?.id;
    const id = asRecord(rawId)?.value ?? rawId;
    const netflixId = typeof id === "number" || typeof id === "string" ? String(id) : "";
    const rawType = record.type ?? summary?.type;
    const type = String(asRecord(rawType)?.value ?? rawType ?? "").toLowerCase();
    const hasParent = rawId != null || series != null || parent != null;
    const standalone = !hasParent && ["movie", "film", "special", "standalone"].includes(type);
    const workId = standalone ? watchId : netflixId;
    if (!/^\d{1,20}$/.test(workId) || (!standalone && workId === watchId)) return null;
    const indexedSeries = asRecord(asRecord(root?.videos)?.[workId])
      ?? asRecord(asRecord(asRecord(root?.entities)?.videos)?.[workId]);
    const work = standalone ? record : series ?? indexedSeries;
    const workSummary = standalone ? summary : seriesSummary;
    const rawTitle = standalone ? record.title ?? summary?.title
      : record.seriesTitle ?? record.showTitle ?? series?.title ?? seriesSummary?.title
        ?? indexedSeries?.title ?? (typeof record.episodeTitle === "string" ? record.title : undefined);
    const cleanText = (raw: unknown): string => {
      const value = asRecord(raw)?.value ?? raw;
      return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 500) : "";
    };
    const title = cleanText(rawTitle);
    const titles: string[] = [];
    const rawTitles = work?.titles;
    for (const raw of [title, work?.originalTitle, workSummary?.originalTitle,
      ...(Array.isArray(rawTitles) ? rawTitles.slice(0, 4) : [])]) {
      const text = cleanText(raw);
      if (text && !titles.includes(text)) titles.push(text);
      if (titles.length === 4) break;
    }
    const integer = (raw: unknown): number | undefined => {
      const value = asRecord(raw)?.value ?? raw;
      const number = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
      return Number.isSafeInteger(number) && number > 0 ? number : undefined;
    };
    const year = integer(work?.year ?? work?.releaseYear ?? workSummary?.year ?? record.year ?? record.releaseYear);
    const seasonCount = integer(work?.seasonCount ?? workSummary?.seasonCount ?? record.seasonCount);
    const episodeCount = integer(work?.episodeCount ?? workSummary?.episodeCount ?? record.episodeCount);
    const language = cleanText(work?.originalLanguage ?? workSummary?.originalLanguage ?? record.originalLanguage);
    const netflixKind = standalone ? "standalone" : "series";
    const workOverview = includePlot ? synopsis(work) || synopsis(workSummary) : "";
    const plot: NetflixPlotMetadata | undefined = includePlot ? { netflixId: workId, netflixKind, ...(workOverview ? { overview: workOverview } : {}),
      ...(!standalone ? readEpisodePlot(asRecord(record.plotEpisode) ?? record, work, watchId) : {}) } : undefined;
    return { netflixId: workId, netflixKind, ...(plot ? { plot } : {}),
      ...(title ? { title } : {}), ...(titles.length ? { titles } : {}),
      ...(year && year >= 1000 && year <= 9999 ? { year } : {}),
      ...(seasonCount ? { seasonCount } : {}), ...(episodeCount ? { episodeCount } : {}),
      ...(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(language) ? { originalLanguage: language } : {}) };
  }
  const root = asRecord(value);
  if (!root) return null;
  const direct = safeCall(() => fromRecord(root, contextBound));
  if (direct) return direct;
  // 优先读当前媒体/按 watch ID 索引的已知路径，避免大型 app 图耗尽扫描预算。
  const videos = asRecord(safeCall(() => root.videos));
  const entities = asRecord(safeCall(() => asRecord(root.entities)?.videos));
  for (const field of ["videoModel", "videoMetadata", "movieMetadata", "currentVideo", "video", watchId]) {
    const work = safeCall(() => fromRecord(root[field]));
    if (work) return work;
  }
  for (const candidate of [safeCall(() => videos?.[watchId]), safeCall(() => entities?.[watchId])]) {
    const work = safeCall(() => fromRecord(candidate));
    if (work) return work;
  }
  const scan = collectObjects(value, { filter: (record) => safeCall(() => {
    const data = asRecord(record.value) ?? record;
    const summary = asRecord(asRecord(data.summary)?.value) ?? asRecord(data.summary);
    const id = data.videoId ?? data.movieId ?? data.episodeId ?? summary?.id ?? data.id;
    return id != null && String(id) === watchId;
  }) === true, limit: 32 });
  // 已正向匹配当前媒体的记录可用；预算耗尽不否定此前取得的证据。
  for (const record of scan.objects) {
    const work = safeCall(() => fromRecord(record));
    if (work) return work;
  }
  return null;
}

/** getter 独立隔离：首个 getter 抛错或没有父作品信息仍可读取第二个。 */
export function netflixWorkFromPlayer(
  player: { getMovieMetadata?(): unknown; getVideoMetadata?(): unknown },
  app: { getState?(): unknown } | undefined,
  watchId: string,
  sessionId?: string,
  includePlot = false,
): NetflixWorkMetadata | null {
  const state = asRecord(safeCall(() => app?.getState?.()));
  const videoPlayer = asRecord(safeCall(() => state?.videoPlayer));
  const metadataByWatchId = asRecord(safeCall(() => videoPlayer?.videoMetadata));
  const indexed = safeCall(() => {
    const metadata = asRecord(metadataByWatchId?.[watchId]);
    if (typeof metadata?.getCurrentVideo !== "function") return null;
    const current = asRecord(metadata.getCurrentVideo.call(metadata));
    const currentVideo = asRecord(current?._video);
    const currentId = currentVideo?.id;
    const episodeId = currentVideo?.episodeId;
    if (currentId == null && episodeId == null) return null;
    for (const id of [currentId, episodeId]) {
      if (id != null && ((typeof id !== "number" && typeof id !== "string") || String(id) !== watchId)) return false;
    }

    const work = asRecord(asRecord(metadata._metadataObject)?.video);
    const id = work?.id;
    if (!work || (typeof id !== "number" && typeof id !== "string") || !/^\d{1,20}$/.test(String(id))) return null;
    const type = typeof work.type === "string" ? work.type.toLowerCase() : "";
    if (type === "show" || type === "series") {
      return String(id) === watchId ? false : readNetflixWorkMetadata({ videoId: watchId, series: work,
        ...(includePlot ? { plotEpisode: currentVideo } : {}) }, watchId, false, includePlot);
    }
    if (type === "movie") return String(id) !== watchId ? false : readNetflixWorkMetadata(work, watchId, false, includePlot);
    return null;
  });
  // 索引模型确认了身份冲突时，不能用旧来源覆盖该证据。
  if (indexed === false) return null;
  if (indexed) return indexed;

  const movie = safeCall(() => readNetflixWorkMetadata(player.getMovieMetadata?.(), watchId, true, includePlot));
  if (movie) return movie;
  const video = safeCall(() => readNetflixWorkMetadata(player.getVideoMetadata?.(), watchId, true, includePlot));
  if (video) return video;
  if (sessionId) {
    const current = safeCall(() => {
      const players = asRecord(asRecord(videoPlayer?.cadmiumPlayerRepository)?.playersById);
      return readNetflixWorkMetadata(players?.[sessionId], watchId, false, includePlot);
    });
    if (current) return current;
  }
  if (!state || !videoPlayer || !metadataByWatchId) return readNetflixWorkMetadata(state, watchId, false, includePlot);
  // 通用扫描不能从其他索引项或未验证模型的内部数据恢复作品。
  return safeCall(() => {
    const playerFields = Object.getOwnPropertyDescriptors(videoPlayer);
    delete playerFields.videoMetadata;
    const stateFields = Object.getOwnPropertyDescriptors(state);
    stateFields.videoPlayer = {
      value: Object.create(Object.getPrototypeOf(videoPlayer), playerFields),
      enumerable: stateFields.videoPlayer?.enumerable,
    };
    return readNetflixWorkMetadata(Object.create(Object.getPrototypeOf(state), stateFields), watchId, false, includePlot);
  }) ?? null;
}
