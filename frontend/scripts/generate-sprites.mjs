// Makes the smaller WebPs the site serves from each 1254 × 1254 original in
// public/sprites/. Run it when the art changes and commit what it writes:
//
//   npm run sprites
//
// The originals stay as they are. Share cards and the largest srcset candidate use them.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { spriteWidths } from "../components/catalogue/sprite-paths.ts";
import { PROJECT_SLUGS } from "../lib/project-slugs.ts";

export const sprites = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../public/sprites",
);

// Lossy WebP halves the colour resolution, which smears coloured outlines on copies
// this close to the size they're shown at. Near-lossless keeps them, and is only
// small enough to use on the little ones. The big copy takes lossy at the
// original's quality, where near-lossless would outweigh the original.
export function encoding(width) {
  return width < 960 ? { nearLossless: true, quality: 40 } : { quality: 94, smartSubsample: true };
}

export function renderVariant(original, width) {
  return sharp(original)
    .resize(width, width, { kernel: "lanczos3" })
    .webp({ ...encoding(width), alphaQuality: 100, effort: 4 })
    .toBuffer();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  for (const slug of ["coin", ...PROJECT_SLUGS]) {
    const original = await readFile(path.join(sprites, `${slug}.webp`));
    for (const width of spriteWidths(slug)) {
      const bytes = await renderVariant(original, width);
      await writeFile(path.join(sprites, `${slug}-${width}.webp`), bytes);
      console.log(`${slug}-${width}.webp ${bytes.length}`);
    }
  }
}
