import { describe, expect, it } from "vitest";
import { projectPlayerFrame } from "./projection";

const bounds = { left: 100, top: 50, width: 800, height: 450 };

describe("player frame projection", () => {
  it("keeps viewport coordinates when the mount root does not scale", () => {
    const frame = projectPlayerFrame({
      bounds,
      playerRect: { left: 0, top: 0, width: 1280, height: 720 },
      offsetWidth: 1280,
      offsetHeight: 720,
      coordinateSpace: "viewport",
    });
    expect(frame).toMatchObject({ left: 100, top: 50, width: 800, height: 450, scaleX: 1, scaleY: 1 });
    expect([frame.x(300), frame.y(200)]).toEqual([200, 150]);
  });

  it("subtracts the mount root origin and divides by CSS scale in player space", () => {
    const frame = projectPlayerFrame({
      bounds,
      playerRect: { left: 40, top: 20, width: 640, height: 360 },
      offsetWidth: 1280,
      offsetHeight: 720,
      coordinateSpace: "player",
    });
    expect(frame).toMatchObject({ left: 120, top: 60, width: 1600, height: 900, scaleX: 0.5, scaleY: 0.5 });
    expect([frame.x(300), frame.y(200)]).toEqual([400, 300]);
  });
});
