import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { spriteWidths } from "../components/catalogue/sprite-paths.ts";
import { PROJECT_SLUGS } from "../lib/project-slugs.ts";
import { renderVariant, sprites } from "../scripts/generate-sprites.mjs";

const pixels = (bytes) => sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });

// The worst 8 x 8 block, so an edit to one eye shows up as much as a new drawing.
// Colour counts only as far as alpha lets it show.
function worstBlock(a, b, width) {
  let worst = 0;
  for (let top = 0; top < width; top += 8) {
    for (let left = 0; left < width; left += 8) {
      let sum = 0;
      let count = 0;
      for (let y = top; y < Math.min(top + 8, width); y++) {
        for (let x = left; x < Math.min(left + 8, width); x++) {
          const i = (y * width + x) * 4;
          for (let c = 0; c < 3; c++) {
            sum += Math.abs(a[i + c] * a[i + 3] - b[i + c] * b[i + 3]) / 255;
          }
          sum += Math.abs(a[i + 3] - b[i + 3]);
          count += 4;
        }
      }
      worst = Math.max(worst, sum / count);
    }
  }
  return worst;
}

// Pixels with a little slack, not bytes: the encoder can round differently by CPU.
test("the committed sprite copies are what `npm run sprites` makes from the originals", async () => {
  for (const slug of ["coin", ...PROJECT_SLUGS]) {
    const original = await readFile(path.join(sprites, `${slug}.webp`));
    for (const width of spriteWidths(slug)) {
      const name = `${slug}-${width}.webp`;
      const committed = await pixels(await readFile(path.join(sprites, name)));
      const fresh = await pixels(await renderVariant(original, width));
      assert.deepEqual([committed.info.width, committed.info.height], [width, width], name);
      const difference = worstBlock(committed.data, fresh.data, width);
      assert.ok(
        difference <= 4,
        `${name} is stale (${difference.toFixed(1)}), run npm run sprites`,
      );
    }
  }
});
