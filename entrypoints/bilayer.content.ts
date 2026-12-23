import { defineContentScript } from "wxt/utils/define-content-script";
import { startContent } from "../extension/src/content/content";

export default defineContentScript({
  matches: [
    "https://netflix.com/*",
    "https://www.netflix.com/*",
    "https://www.youtube.com/*",
    "https://bilibili.com/*",
    "https://www.bilibili.com/*"
  ],
  runAt: "document_start",
  main() {
    startContent();
  }
});
