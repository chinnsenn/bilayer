// [INPUT]: 字幕外观值、设置写入与共用编辑暂停租约。
// [OUTPUT]: 提供播放器外观编辑模式、角色与持久化反馈。
// [POS]: content/ 的外观编辑控制器，与术语表编辑共享播放恢复权。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
import {
  EDIT_RANGES, clampToRange, constrainCenter, normalizeAppearanceEdit, quantizeToStep,
  type AppearanceEditValue,
} from "../appearanceEdit";
import type { ContentSettings } from "../settingsTypes";
import type { SubtitleEditIntent, SubtitleEditLabels, SubtitleEditMode, SubtitleRole, SubtitleOverlay } from "./overlay";
import { createPlayerEditPause, type EditMedia, type PlayerEditPause } from "./playerEditPause";

export interface AppearanceEditState {
  active: boolean;
  role: SubtitleRole;
}

export interface PlayerAppearanceEditDeps {
  overlay: Pick<SubtitleOverlay, "setEditMode" | "setEditRole" | "clearEditDraft" | "setEditIntentHandler">;
  /** 缺省时只做视觉调整，不触碰播放。 */
  media?: EditMedia;
  pause?: PlayerEditPause;
  /** 视频已被首句等待暂停时接管这次暂停的恢复权；返回是否接管。 */
  adoptWaitPause?(): boolean;
  getSettings(): ContentSettings;
  send(message: unknown): Promise<unknown>;
  /** 读取当前界面语言的文案；键缺失由 content 的翻译层负责。 */
  text(key: string): string;
  /** 复用播放器的状态胶囊：写入失败必须可见，不能静默。 */
  notify(message: string): void;
  clearNotice(): void;
  /** 从就地浮动编辑胶囊一键打开外观设置抽屉。 */
  openSettings?(): void;
  /** 把模式事实推给设置抽屉，保持按钮与分段切换同步。 */
  publish(state: AppearanceEditState): void;
}

export interface PlayerAppearanceEdit {
  active(): boolean;
  role(): SubtitleRole;
  /** 设置抽屉消息入口；非法角色一律忽略。 */
  handle(action: { action: "enter" | "exit" | "role"; role?: unknown }): void;
  enter(role?: SubtitleRole): void;
  exit(): void;
  setRole(role: SubtitleRole): void;
  /** 抽屉重新打开时补发当前事实。 */
  publish(): void;
  /** 播放器换 video：不恢复旧视频，退出调整并释放监听。 */
  videoChanged(): void;
  /** 同页换媒体（video 元素可能复用）：不恢复该片暂停，退出调整。 */
  mediaChanged(): void;
  dispose(): void;
}

export function createPlayerAppearanceEdit({
  overlay,
  media,
  pause: sharedPause,
  adoptWaitPause,
  getSettings,
  send,
  text,
  notify,
  clearNotice,
  openSettings,
  publish,
}: PlayerAppearanceEditDeps): PlayerAppearanceEdit {
  let editing = false;
  let role: SubtitleRole = "primary";
  let disposed = false;
  let saveChain: Promise<void> = Promise.resolve();
  const pause = sharedPause ?? createPlayerEditPause({ media, adoptWaitPause, onUserPlay: () => finish(false) });

  function state(): AppearanceEditState {
    return { active: editing, role };
  }

  function push(): void {
    publish(state());
  }

  function labels(): SubtitleEditLabels {
    return {
      done: text("appearanceEditDone"),
      move: text("appearanceEditMove"),
      size: text("appearanceEditSize"),
      width: text("appearanceEditWidth"),
      band: text("appearanceEditBand"),
      positionReadout: text("appearanceEditReadoutPosition"),
      sizeReadout: text("appearanceEditReadoutSize"),
      widthReadout: text("appearanceEditReadoutWidth"),
      rolePrimary: text("appearanceSubtitleFirst"),
      roleSecondary: text("appearanceSubtitleSecond"),
      more: text("playerMenuSettings"),
      escHint: text("appearanceEditEscHint"),
    };
  }

  function prepare(edit: AppearanceEditValue): AppearanceEditValue | null {
    if (edit.field === "CenterY") {
      const settings = getSettings();
      const value = constrainCenter(edit.value, edit.role, settings, edit.minGapPercent);
      return { role: edit.role, field: "CenterY", value };
    }
    const range = EDIT_RANGES[edit.field];
    const value = clampToRange(quantizeToStep(edit.value, range), range);
    const normalized = normalizeAppearanceEdit({ role: edit.role, field: edit.field, value });
    return normalized ? { role: normalized.role, field: normalized.field, value: normalized.value } : null;
  }

  function commit(edit: AppearanceEditValue): void {
    const prepared = prepare(edit);
    if (!prepared) {
      overlay.clearEditDraft();
      return;
    }
    saveChain = saveChain.then(async () => {
      if (disposed) return;
      const response = await send({ type: "BILAYER_APPLY_APPEARANCE", edit: prepared }).catch(() => null);
      if (disposed) return;
      if (typeof response === "object" && response !== null && "ok" in response && response.ok === true) {
        clearNotice();
        return;
      }
      // 后台拒绝或存储失败：回到最近一次持久值，并把失败留在播放器提示上。
      overlay.clearEditDraft();
      notify(text("appearanceSaveFailed"));
    });
  }

  function onIntent(intent: SubtitleEditIntent): void {
    if (disposed) return;
    if (intent.type === "enter") {
      // 播放器悬停按钮的进入意图；与抽屉入口共用同一 enter，不另起状态机。
      enter(intent.role);
      return;
    }
    if (intent.type === "select") {
      setRole(intent.role);
      return;
    }
    if (intent.type === "commit") {
      commit(intent.edit);
      return;
    }
    if (intent.type === "openSettings") {
      openSettings?.();
      return;
    }
    if (intent.type === "exit") exit();
  }

  function finish(resume: boolean): void {
    if (disposed || !editing) return;
    editing = false;
    pause.exit("appearance", resume);
    overlay.setEditIntentHandler(null);
    overlay.setEditMode(null);
    push();
  }

  function enter(nextRole?: SubtitleRole): void {
    if (disposed) return;
    role = nextRole ?? role;
    if (!editing) {
      editing = true;
      pause.enter("appearance");
    }
    clearNotice();
    const mode: SubtitleEditMode = { role, labels: labels() };
    overlay.setEditIntentHandler(onIntent);
    overlay.setEditMode(mode);
    push();
  }

  function exit(): void {
    finish(true);
  }

  function setRole(next: SubtitleRole): void {
    if (disposed || next === role) return;
    role = next;
    overlay.setEditRole(next);
    push();
  }

  function handle(action: { action: "enter" | "exit" | "role"; role?: unknown }): void {
    if (disposed) return;
    const next = action.role === "primary" || action.role === "secondary" ? action.role : undefined;
    if (action.action === "enter") enter(next);
    else if (action.action === "exit") exit();
    else if (action.action === "role" && next) setRole(next);
  }

  return {
    active: () => editing,
    role: () => role,
    handle,
    enter,
    exit,
    setRole,
    publish: push,
    videoChanged() {
      finish(false);
    },
    mediaChanged() {
      finish(false);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (editing) {
        editing = false;
        pause.exit("appearance", false);
        overlay.setEditIntentHandler(null);
        overlay.setEditMode(null);
      }
    },
  };
}
