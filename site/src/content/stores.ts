export type StoreStatus = "live" | "pending";

export interface BrowserStoreConfig {
  status: StoreStatus;
  url: string;
}

export const BROWSER_STORES: Record<"chrome" | "edge" | "firefox", BrowserStoreConfig> = {
  chrome: {
    status: "live",
    url: "https://chromewebstore.google.com/detail/bilayer/doabnhncdcfnonmeifcdmgpkeocicpgj",
  },
  edge: {
    status: "live",
    url: "https://microsoftedge.microsoft.com/addons/detail/emomdngbklohgkminmgjpogchipjmfdm",
  },
  firefox: {
    status: "pending",
    url: "https://addons.mozilla.org/firefox/addon/bilayer/",
  },
};
