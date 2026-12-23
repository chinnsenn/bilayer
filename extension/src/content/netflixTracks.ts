import type { Track } from "../runtimeTypes";

export interface NetflixTrack {
  metadata: Track;
  trackId: string;
  url: string;
}
export function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}
export function trackId(value: Record<string, unknown>): string {
  return String(value.trackId ?? value.id ?? value.new_track_id ?? value.downloadableId ?? "").trim();
}
export function normalizeUrl(value: unknown): string {
  return text(value).trim().replace(/\\\//g, "/").replace(/&amp;/g, "&");
}
export function isNativeOffTrack(track: Record<string, unknown>): boolean {
  return track.isNoneTrack === true || track.isForcedNarrative === true || track.isForced === true;
}
const priorities = [/webvtt/i, /dfxp/i, /ttml/i, /xml/i, /simplesdh/i];
const imageFormat = /image|jpeg|jpg|png|svg|stpp|itt|nflx-cmisc/i;
const labelDecorations = [
  { trackType: /closedcaptions|closecaptions|cc/i, existing: /\bcc\b/i, suffix: " [CC]" },
  { trackType: /subtitle/i, existing: /\bsub\b/i, suffix: " [SUB]" }
];

export function normalizeNetflixTracks(payload: unknown): NetflixTrack[] {
  const candidates: Record<string, unknown>[] = [];
  const seen = new WeakSet<object>();
  function collect(value: unknown, depth: number): void {
    if (!value || typeof value !== "object" || seen.has(value) || depth > 16 || candidates.length >= 10000) return;
    seen.add(value);
    const record = object(value);
    if (record) candidates.push(record);
    for (const child of Object.values(value)) collect(child, depth + 1);
  }
  collect(payload, 0);
  const tracks = new Map<string, NetflixTrack & { priority: number }>();
  for (const candidate of candidates) {
    const id = trackId(candidate);
    const language = String(candidate.bcp47 ?? candidate.language ?? candidate.languageCode ?? candidate.locale ?? "").trim();
    const type = String(candidate.rawTrackType ?? candidate.trackType ?? candidate.type ?? "subtitle");
    if (!id || !language || isNativeOffTrack(candidate) || candidate.isImageBased === true) continue;
    const label = String(candidate.languageDescription ?? candidate.displayName ?? candidate.label ?? candidate.name ?? language).trim();
    const decoration = labelDecorations.find((entry) => entry.trackType.test(type) && !entry.existing.test(label));
    const suffix = decoration?.suffix ?? "";
    const variant = text(candidate.trackVariant);
    const decorated = `${label}${suffix}${variant && !label.includes(variant) ? ` [${variant}]` : ""}`;
    const formats: Array<{ format: string; url: string }> = [];
    for (const value of [candidate.url, candidate.downloadUrl, ...Object.values(object(candidate.downloadUrls) ?? {})]) {
      if (typeof value === "string") formats.push({ format: "direct", url: value });
    }
    for (const [format, raw] of Object.entries(object(candidate.downloadables) ?? object(candidate.ttDownloadables) ?? {})) {
      const downloadable = object(raw);
      if (!downloadable) continue;
      for (const value of Object.values(object(downloadable.downloadUrls) ?? {})) {
        if (typeof value === "string") formats.push({ format, url: value });
      }
      if (Array.isArray(downloadable.urls))
        for (const entry of downloadable.urls) {
          const url = text(object(entry)?.url);
          if (url) formats.push({ format, url });
        }
    }
    if (!formats.length && candidate.source === "player-api") formats.push({ format: "lazy", url: "" });
    for (const format of formats) {
      if (imageFormat.test(`${format.format} ${format.url}`)) continue;
      const index = priorities.findIndex((pattern) => pattern.test(`${format.format} ${format.url}`));
      const priority = index < 0 ? priorities.length : index;
      const previous = tracks.get(id);
      if (previous && previous.priority <= priority) continue;
      tracks.set(id, {
        metadata: { key: `netflix:${encodeURIComponent(id)}`, language, label: decorated, type, origin: "human", format: "text" },
        trackId: id,
        url: normalizeUrl(format.url),
        priority
      });
    }
  }
  return [...tracks.values()].map(({ priority: _priority, ...track }) => track);
}
export function normalizeTracks(payload: unknown): Track[] {
  return normalizeNetflixTracks(payload).map((track) => track.metadata);
}
