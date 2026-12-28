import { readFileSync } from "node:fs";
import { contentVersion } from "./sprite-paths.ts";

// Browsers cache these files for a day, so a replaced capture needs a new URL.
export function shotPath(slug: string, width: 800 | 1600): string {
  const bytes = readFileSync(`public/shots/${slug}-${width}.webp`);
  return `/shots/${slug}-${width}.webp?v=${contentVersion(bytes)}`;
}
