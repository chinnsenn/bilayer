import { defineBackground } from "wxt/utils/define-background";
import { installBackground } from "../extension/src/background/service_worker";

export default defineBackground(() => installBackground());
