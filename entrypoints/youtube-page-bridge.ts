import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { installYouTubePageBridge } from "../extension/src/page/youtube-page-bridge";

export default defineUnlistedScript(() => installYouTubePageBridge());
