import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import animationsData from "../../src/data/animations.json";
import assetManifest from "../../src/data/asset_manifest.json";
import { assetManifestSchema } from "../../src/data/validation";
import type { AnimationsData } from "../../src/assets/OfflineAssetCache";

const animations = animationsData as AnimationsData;

/** PNG header: width/height are big-endian u32 at byte offsets 16 and 20. */
function pngSize(path: string): { width: number; height: number } {
  const buf = readFileSync(path);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe("pixel-art sprite assets", () => {
  const manifest = assetManifestSchema.parse(assetManifest);

  it("the manifest schema accepts pixelSpritesDir", () => {
    expect(manifest.characters?.some((c) => c.generatedAssets?.pixelSpritesDir)).toBe(true);
  });

  it("every frame referenced by animations.json exists in each character's pixelSpritesDir, as a 64×64 PNG", () => {
    for (const character of manifest.characters ?? []) {
      const dir = character.generatedAssets?.pixelSpritesDir;
      if (!dir) continue;
      const set = animations[character.id];
      expect(set, `${character.id} has animations`).toBeDefined();
      for (const frames of Object.values(set.animations)) {
        for (const frame of frames) {
          const path = `public/${dir}${frame}.png`;
          expect(existsSync(path), `${path} exists`).toBe(true);
          expect(pngSize(path), path).toEqual({ width: 64, height: 64 });
        }
      }
    }
  });
});
