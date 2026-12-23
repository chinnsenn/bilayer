import { ref, type Ref } from "vue";
import {
  DRAWER_APPEARANCE_EDIT, DRAWER_APPEARANCE_STATE, type DrawerAppearanceAction,
} from "../../../extension/src/appearanceEdit";
import type { Role } from "../../../extension/src/settingsTypes";

export interface DrawerAppearanceBridge {
  active: Ref<boolean>;
  role: Ref<Role>;
  enter(role: Role): void;
  exit(): void;
  /** 仅调整模式中把角色切换告诉播放器；未进入模式时只更新本地分段。 */
  setRole(role: Role): void;
  /** 父页面 → 设置页的状态同步；返回是否消费了这条消息。 */
  handleMessage(data: unknown): boolean;
}

export function createDrawerAppearanceBridge(
  post: (message: DrawerAppearanceAction & { type: string }) => void,
): DrawerAppearanceBridge {
  const active = ref(false);
  const role = ref<Role>("primary");

  function send(action: DrawerAppearanceAction): void {
    post({ type: DRAWER_APPEARANCE_EDIT, ...action });
  }

  return {
    active,
    role,
    enter(next) {
      active.value = true;
      role.value = next;
      send({ action: "enter", role: next });
    },
    exit() {
      if (!active.value) return;
      active.value = false;
      send({ action: "exit", role: role.value });
    },
    setRole(next) {
      if (role.value === next) return;
      role.value = next;
      if (active.value) send({ action: "role", role: next });
    },
    handleMessage(data) {
      if (typeof data !== "object" || data === null || !("type" in data)) return false;
      if (data.type !== DRAWER_APPEARANCE_STATE) return false;
      const nextActive = "active" in data ? data.active : undefined;
      const nextRole = "role" in data ? data.role : undefined;
      if (typeof nextActive !== "boolean") return false;
      if (nextRole !== "primary" && nextRole !== "secondary") return false;
      active.value = nextActive;
      role.value = nextRole;
      return true;
    },
  };
}
