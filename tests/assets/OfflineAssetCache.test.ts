import { describe, expect, it } from "vitest";
import { collectAssetUrls, type AnimationsData } from "../../src/assets/OfflineAssetCache";
import type { AssetManifest } from "../../src/assets/PreloadManager";
import assetManifest from "../../src/data/asset_manifest.json";
import animationsData from "../../src/data/animations.json";

const manifest = assetManifest as AssetManifest;
const animations = animationsData as AnimationsData;

describe("collectAssetUrls", () => {
  it("collects icons, portraits, atlases and animation sprite frames for the real manifest", () => {
    const urls = collectAssetUrls(manifest, animations, "/justurbanities/");

    expect(urls.length).toBeGreaterThan(100);
    expect(urls.every((url) => url.startsWith("/justurbanities/assets/characters/"))).toBe(true);
    expect(urls).toContain("/justurbanities/assets/characters/maya/icons/icon_maya.png");
    expect(urls).toContain("/justurbanities/assets/characters/anna/portraits/portrait_anna_neutral.png");
    expect(urls).toContain("/justurbanities/assets/characters/ben/atlas/ben_atlas.json");
    // sprite frames come from animations.json: <pixelSpritesDir><frame>.png (pixel art replaces the legacy frames)
    expect(urls).toContain("/justurbanities/assets/characters/anna/pixel/char_anna_talk_front_01.png");
    expect(urls.some((url) => url.includes("/anna/sprites/"))).toBe(false);
    // reference sheets are not runtime assets
    expect(urls.some((url) => url.includes("/references/"))).toBe(false);
  });

  it("prefers pixelSpritesDir over spritesDir and falls back when it is absent", () => {
    const anim: AnimationsData = { a: { atlas: "a", frameRate: 8, animations: { idle_down: ["char_a_idle_down_01"] } } };
    const withPixel: AssetManifest = {
      characters: [{ id: "a", generatedAssets: { spritesDir: "old/", pixelSpritesDir: "pixel/" } }]
    };
    const legacy: AssetManifest = { characters: [{ id: "a", generatedAssets: { spritesDir: "old/" } }] };
    expect(collectAssetUrls(withPixel, anim, "/")).toEqual(["/pixel/char_a_idle_down_01.png"]);
    expect(collectAssetUrls(legacy, anim, "/")).toEqual(["/old/char_a_idle_down_01.png"]);
  });

  it("deduplicates and tolerates characters without animations", () => {
    const tinyManifest: AssetManifest = {
      characters: [
        {
          id: "x",
          generatedAssets: {
            icon: "assets/characters/x/icons/icon_x.png",
            portraits: { neutral: "assets/characters/x/icons/icon_x.png" }
          }
        }
      ]
    };
    const urls = collectAssetUrls(tinyManifest, {}, "/");
    expect(urls).toEqual(["/assets/characters/x/icons/icon_x.png"]);
  });
});
