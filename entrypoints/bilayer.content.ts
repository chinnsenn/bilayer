import { defineContentScript } from "wxt/utils/define-content-script";
import { startContent } from "../extension/src/content/content";
import siteManifest from "../extension/src/siteManifest.json";

export default defineContentScript({
  matches: siteManifest.staticSites.flatMap((site) => site.hosts.map((host) => `https://${host}/*`)),
  runAt: "document_start",
  main() {
    startContent();
  }
});
