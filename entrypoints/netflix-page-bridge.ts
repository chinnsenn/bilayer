import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { installNetflixPageBridge } from "../extension/src/page/netflix-page-bridge";

export default defineUnlistedScript(() => installNetflixPageBridge());
