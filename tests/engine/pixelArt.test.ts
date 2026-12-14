import { describe, expect, it } from "vitest";
import { PIXEL_SCALE, pixelSpriteRect } from "../../src/engine/pixelArt";
import { AnimatedSprite, type AnimationSet } from "../../src/engine/AnimatedSprite";

describe("pixelSpriteRect", () => {
  it("scales a 64×64 frame by an integer factor", () => {
    const r = pixelSpriteRect(500, 400, 64, 64);
    expect(PIXEL_SCALE).toBe(3);
    expect(r.width).toBe(192);
    expect(r.height).toBe(192);
    expect(Number.isInteger(r.width / 64)).toBe(true);
  });

  it("centres horizontally and aligns the bottom to the feet", () => {
    const r = pixelSpriteRect(500, 400, 64, 64);
    expect(r.x).toBe(500 - 96);
    expect(r.y).toBe(400 - 192);
  });

  it("rounds the position to whole pixels so blocks stay on the grid while moving", () => {
    const r = pixelSpriteRect(500.4, 399.6, 64, 64);
    expect(Number.isInteger(r.x)).toBe(true);
    expect(Number.isInteger(r.y)).toBe(true);
  });

  it("honours a custom scale", () => {
    const r = pixelSpriteRect(0, 100, 32, 48, 2);
    expect(r).toEqual({ x: -32, y: 4, width: 64, height: 96 });
  });
});

describe("AnimatedSprite pixelArt flag", () => {
  const set: AnimationSet = { atlas: "x", frameRate: 8, animations: { idle_down: ["i0"] } };
  const frames = new Map<string, HTMLImageElement>();

  it("defaults to false and carries the flag when set", () => {
    expect(new AnimatedSprite(set, frames).pixelArt).toBe(false);
    expect(new AnimatedSprite(set, frames, true).pixelArt).toBe(true);
  });
});
