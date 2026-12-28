import { createHash } from "node:crypto";

// The smaller copies scripts/generate-sprites.mjs makes of each original. The coin
// only ever shows at 36px.
export function spriteWidths(slug: string): number[] {
  return slug === "coin" ? [108] : [216, 432, 960];
}

export function contentVersion(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 12);
}

export function spritePath(slug: string, bytes: Uint8Array, width?: number): string {
  const version = contentVersion(bytes);
  const name = width === undefined ? slug : `${slug}-${width}`;
  return `/sprites/${name}.webp?v=${version}`;
}
