import { createHash } from "node:crypto";

export function spritePath(slug: string, bytes: Uint8Array): string {
  const version = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  return `/sprites/${slug}.webp?v=${version}`;
}
