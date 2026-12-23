export interface SoftFontUrls {
  geistMono400: string;
  geistMono500: string;
  plusJakartaSans500: string;
  plusJakartaSans700: string;
}

const documents = new WeakMap<Document, Map<string, Promise<readonly FontFace[]>>>();
const faces = new WeakMap<Document, Map<string, Promise<FontFace>>>();

export function loadSoftFonts(document: Document, language: string, urls: SoftFontUrls): Promise<readonly FontFace[]> {
  // URL 必须由 Vite 或 runtime.getURL 提供；禁止相对地址落到视频站点。
  const sources = [
    { family: "Bl2 Plus Jakarta Sans", weight: "500", url: new URL(urls.plusJakartaSans500).href },
    { family: "Bl2 Plus Jakarta Sans", weight: "700", url: new URL(urls.plusJakartaSans700).href },
    { family: "Bl2 Geist Mono", weight: "400", url: new URL(urls.geistMono400).href },
    { family: "Bl2 Geist Mono", weight: "500", url: new URL(urls.geistMono500).href },
  ];
  let requests = documents.get(document);
  if (!requests) { requests = new Map(); documents.set(document, requests); }
  const key = JSON.stringify([language, ...sources.map(({ url }) => url)]);
  const cached = requests.get(key);
  if (cached) return cached;
  let registry = faces.get(document);
  if (!registry) { registry = new Map(); faces.set(document, registry); }
  const fonts = registry;
  const request = Promise.all(sources.map(({ family, weight, url }) => {
    const faceKey = `${family}:${weight}:${url}`;
    const existing = fonts.get(faceKey);
    if (existing) return existing;
    const face = new FontFace(family, `url(${JSON.stringify(url)}) format("woff2")`, { weight, style: "normal", display: "swap" });
    const loading = face.load().then((loaded) => { document.fonts.add(loaded); return loaded; });
    fonts.set(faceKey, loading);
    return loading;
  }));
  requests.set(key, request);
  return request;
}
