// [INPUT]: 依赖部署时由 scripts/store-status.mjs 写入的 storeStatus.json。
// [OUTPUT]: 提供每家商店按钮下的版本说明。没有信息时为空，页面只显示商店链接。
// [POS]: 官网商店版本与审核状态的展示规则。仓库里的 JSON 保持为空，真实数据只在部署时写入。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import storeStatus from "../content/storeStatus.json";
import type { SiteCopy } from "../content/copy";
import { withVersion } from "./release";

export interface StoreVersions {
  available: string | null;
  inReview: string | null;
}

export type StoreStatusFile = Record<"chrome" | "edge" | "firefox", StoreVersions>;

export const STORE_STATUS: StoreStatusFile = storeStatus;

/** 可安装的版本在前，审核中的版本在后，缺哪个就不写哪个。 */
export function storeVersionNotes({ available, inReview }: StoreVersions, copy: SiteCopy["storeVersions"]): string[] {
  return [
    ...(available ? [withVersion(copy.available, available)] : []),
    ...(inReview ? [withVersion(copy.inReview, inReview)] : []),
  ];
}
