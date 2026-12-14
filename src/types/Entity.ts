export type RenderableEntity = {
  id: string;
  label?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  image?: HTMLImageElement;
  /** `image` is pixel art: drawn at an integer scale with smoothing off (see engine/pixelArt.ts). */
  pixelArt?: boolean;
  color?: string;
  interactive?: boolean;
  /** Per-entity proximity reach (world units). Omit to use the default. */
  interactionRadius?: number;
};
