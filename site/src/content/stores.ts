export type StoreStatus = "live" | "pending";

export interface BrowserStoreConfig {
  status: StoreStatus;
  url: string;
}

export const BROWSER_STORES: Record<"chrome" | "firefox", BrowserStoreConfig> = {
  chrome: {
    status: "live",
    url: "https://chromewebstore.google.com/detail/bilayer/doabnhncdcfnonmeifcdmgpkeocicpgj",
  },
  firefox: {
    status: "pending",
    url: "https://addons.mozilla.org/firefox/addon/bilayer/",
  },
};
