import { inject, type InjectionKey, type Ref } from "vue";
import type { SettingsStoreApi } from "../composables/useSettingsStore";
import type { GroupId } from "./groups";
import type { DrawerAppearanceBridge } from "./drawerAppearance";
import type { DiagnosticDrawerSelection } from "../../../extension/src/diagnosticsTypes";
import type { GlossaryDrawerSelection } from "../../../extension/src/glossary";
import type { ProviderHealthSnapshot } from "../../../extension/src/providerHealth";

export interface SettingsContext {
  /** 响应式设置与 apply(update)：保存失败自动回滚，“未保存 + 重试”由外壳统一展示 */
  store: SettingsStoreApi;
  /** 组内跳转到另一组；URL、历史与焦点归外壳 */
  selectGroup(id: GroupId): void;
  /** 仅 ?drawer=1 存在：外观组据此显示“在播放器上直接调整”并与播放器选中行同步。 */
  drawerAppearance?: DrawerAppearanceBridge;
  /** 仅抽屉：后台按本句请求写的一次性定位；DataGroup 消费后清空。 */
  drawerDiagnostic: Readonly<Ref<DiagnosticDrawerSelection | null>>;
  consumeDrawerDiagnostic(): DiagnosticDrawerSelection | null;
  /** 一次性直达操作（如从错误提示或面板点击“更换模型”）。 */
  drawerAction?: Readonly<Ref<"change-model" | null>>;
  consumeDrawerAction?(): "change-model" | null;
  requestChangeModel?(): void;
  /** AI glossary subpage and work selection; optional for isolated group consumers. */
  glossaryPage?: Readonly<Ref<boolean>>;
  glossaryWorkId?: Ref<string | null>;
  openGlossary?(workId?: string): void;
  closeGlossary?(): void;
  /** Authorized, one-time selection; subtitle text remains outside URL/history. */
  drawerGlossary?: Readonly<Ref<GlossaryDrawerSelection | null>>;
  /** Playback identity survives local navigation; one-time form text and intent do not. */
  glossaryPlayback?: Readonly<Ref<GlossaryDrawerSelection | null>>;
  consumeDrawerGlossary?(): GlossaryDrawerSelection | null;
  /** 后台权威 AI 服务健康态快照；全设置页顶层同源订阅。 */
  providerHealth?: Readonly<Ref<ProviderHealthSnapshot | null>>;
  retryProvider?(providerId?: string): Promise<void>;
}

export const SETTINGS_CONTEXT: InjectionKey<SettingsContext> = Symbol("bilayer.settings.context");

export function useSettingsContext(): SettingsContext {
  const context = inject(SETTINGS_CONTEXT);
  if (!context) throw new Error("useSettingsContext() must be called under the settings shell");
  return context;
}
