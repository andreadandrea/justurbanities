/**
 * Pixel-art sprites are authored on a 64×64 canvas (character ≈ 48 px tall, bottom-centre anchor) and drawn at an
 * INTEGER scale with smoothing off, so every source pixel becomes an exact block of screen pixels (no blur, no uneven
 * pixel sizes). 64 × 3 = 192 world px per frame ≈ the 150 px character height of the previous art.
 */
export const PIXEL_SCALE = 3;

export type PixelRect = { x: number; y: number; width: number; height: number };

/**
 * Destination rect for a pixel-art frame whose feet are at (feetX, feetY): horizontally centred, bottom-aligned,
 * rounded to whole pixels so the blocks stay on the pixel grid while the character moves.
 */
export function pixelSpriteRect(
  feetX: number,
  feetY: number,
  naturalWidth: number,
  naturalHeight: number,
  scale: number = PIXEL_SCALE
): PixelRect {
  const width = naturalWidth * scale;
  const height = naturalHeight * scale;
  return { x: Math.round(feetX - width / 2), y: Math.round(feetY - height), width, height };
}
