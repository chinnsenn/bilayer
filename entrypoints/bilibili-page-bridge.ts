import { defineUnlistedScript } from "wxt/utils/define-unlisted-script";
import { installBilibiliPageBridge } from "../extension/src/page/bilibili-page-bridge";

export default defineUnlistedScript(() => installBilibiliPageBridge());
