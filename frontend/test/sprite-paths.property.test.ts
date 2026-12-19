import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import fc from "fast-check";
import { spritePath } from "../components/catalogue/sprite-paths.ts";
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
