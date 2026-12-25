import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import fc from "fast-check";
import { spritePath, spriteWidths } from "../components/catalogue/sprite-paths.ts";
import { PROJECT_SLUGS } from "../lib/project-slugs.ts";
import { runs } from "./fuzz-runs.mjs";

test("each sprite URL tracks the exact WebP bytes", () => {
  fc.assert(
    fc.property(fc.constantFrom("coin", ...PROJECT_SLUGS), fc.uint8Array(), (slug, bytes) => {
      const version = createHash("sha256").update(bytes).digest("hex").substring(0, 12);
      assert.equal(spritePath(slug, bytes), `/sprites/${slug}.webp?v=${version}`);
    }),
    { numRuns: runs(100) },
  );
});

test("each sized copy has its own URL, versioned by its own bytes", () => {
  fc.assert(
    fc.property(
      fc.constantFrom("coin", ...PROJECT_SLUGS),
      fc.uint8Array(),
      fc.integer({ min: 1, max: 4096 }),
      (slug, bytes, width) => {
        const version = createHash("sha256").update(bytes).digest("hex").substring(0, 12);
        assert.equal(spritePath(slug, bytes, width), `/sprites/${slug}-${width}.webp?v=${version}`);
      },
    ),
    { numRuns: runs(100) },
  );
});

test("the coin gets one small copy and every project gets three", () => {
  assert.deepEqual(spriteWidths("coin"), [108]);
  for (const slug of PROJECT_SLUGS) assert.deepEqual(spriteWidths(slug), [216, 432, 960], slug);
});
