import { describe, expect, it } from "vitest";
import {
  buildContextMenuEntries,
  clampContextMenuPosition,
  hitTestSubtitleLines,
  joinSubtitleLines,
} from "./contextMenuModel";

const line = (role: "primary" | "secondary", text: string, left = 0, top = 0, width = 100, height = 20) => ({
  role,
  text,
  rect: { left, top, width, height },
});

describe("subtitle context menu model", () => {
  it("hits the visible line under the pointer, keeps its request ref and ignores the outside", () => {
    const lines = [
      { ...line("primary", "原文", 10, 10), request: { task: "annotation", batchId: "a" } },
      line("secondary", "译文", 10, 40),
    ];
    expect(hitTestSubtitleLines(20, 15, lines)).toEqual({ role: "primary", text: "原文",
      request: { task: "annotation", batchId: "a" } });
    expect(hitTestSubtitleLines(20, 45, lines)).toEqual({ role: "secondary", text: "译文" });
    expect(hitTestSubtitleLines(5, 60, lines)).toBeNull();
  });

  it("treats whitespace-only lines as empty and keeps the caller order on overlap", () => {
    const lines = [line("primary", "   ", 0, 0), line("secondary", "译文", 0, 0)];
    expect(hitTestSubtitleLines(10, 10, lines)).toEqual({ role: "secondary", text: "译文" });
  });

  it("joins only non-empty rows in display order with a single newline", () => {
    expect(joinSubtitleLines("原文", "译文")).toBe("原文\n译文");
    expect(joinSubtitleLines("", "译文")).toBe("译文");
    expect(joinSubtitleLines("原文", "  ")).toBe("原文");
    expect(joinSubtitleLines("", "  ")).toBe("");
  });

  it("disables copy rows when their text is empty while the request action stays available", () => {
    expect(buildContextMenuEntries("原文", "译文")).toEqual([
      { id: "primary", text: "原文", disabled: false },
      { id: "secondary", text: "译文", disabled: false },
      { id: "both", text: "原文\n译文", disabled: false },
      { id: "request", text: "", disabled: false },
    ]);
    expect(buildContextMenuEntries("", "译文")).toEqual([
      { id: "primary", text: "", disabled: true },
      { id: "secondary", text: "译文", disabled: false },
      { id: "both", text: "译文", disabled: false },
      { id: "request", text: "", disabled: false },
    ]);
    expect(buildContextMenuEntries(" ", "").filter((entry) => entry.id === "request")[0]?.disabled).toBe(false);
  });

  it("clamps the card inside the player visible area and keeps a margin", () => {
    const bounds = { left: 100, top: 50, width: 400, height: 300 };
    expect(clampContextMenuPosition({ x: 200, y: 150 }, { width: 208, height: 100 }, bounds, 8))
      .toEqual({ x: 200, y: 150 });
    expect(clampContextMenuPosition({ x: 490, y: 340 }, { width: 208, height: 100 }, bounds, 8))
      .toEqual({ x: 284, y: 242 });
    expect(clampContextMenuPosition({ x: 101, y: 51 }, { width: 208, height: 100 }, bounds, 8))
      .toEqual({ x: 108, y: 58 });
  });

  it("pins an oversized menu to the top-left inset instead of overflowing", () => {
    expect(clampContextMenuPosition(
      { x: 200, y: 200 },
      { width: 500, height: 400 },
      { left: 0, top: 0, width: 300, height: 200 },
      8,
    )).toEqual({ x: 8, y: 8 });
  });
});
