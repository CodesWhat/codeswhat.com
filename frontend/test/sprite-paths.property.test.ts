import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { spritePaths, spriteScale } from "../components/catalogue/sprite-paths.ts";
import { SPRITES } from "../components/catalogue/sprites.ts";
import { runs } from "./fuzz-runs.mjs";

// Property tests for the sprite path builder. A path is a list of `M{x} {y}h{n}v1h-{n}z`
// rectangles, so decoding it back into pixels shows what the SVG would paint.

type Segment = { x: number; y: number; n: number };
type Colors = Record<string, string | undefined>;

const SEGMENT = /M(\d+) (\d+)h(\d+)v1h-(\d+)z/y;

function decode(d: string): Segment[] {
  const out: Segment[] = [];
  SEGMENT.lastIndex = 0;
  while (SEGMENT.lastIndex < d.length) {
    const m = SEGMENT.exec(d);
    assert.ok(m, `unparseable path at ${SEGMENT.lastIndex}: ${d}`);
    const [x, y, n] = [Number(m[1]), Number(m[2]), Number(m[3])];
    assert.equal(Number(m[4]), n, "the way back must be as wide as the way out");
    assert.ok(n >= 1, "a segment is at least one pixel wide");
    out.push({ x, y, n });
  }
  return out;
}

// "." is clear, a..c have colours in most palettes, z never does.
const ALPHABET = [".", "a", "b", "c", "k", "z"] as const;
const glyph = fc.constantFrom(...ALPHABET);

const rowsOfGlyphs = fc.string({ unit: glyph, maxLength: 14 });
// Long runs of one glyph, so the run-length encoder has something to merge.
const rowsOfRuns = fc
  .array(fc.tuple(glyph, fc.integer({ min: 1, max: 6 })), { maxLength: 6 })
  .map((parts) => parts.map(([g, n]) => g.repeat(n)).join(""));
const row = fc.oneof(rowsOfGlyphs, rowsOfRuns);
const grid = fc.array(row, { maxLength: 8 });

const colour = fc.oneof(
  fc.constantFrom("#fff", "red", "var(--ink)", "x"),
  fc.constant(undefined),
  fc.constant(""),
);
const palette: fc.Arbitrary<Colors> = fc
  // "undefined" is not a glyph, but reading one past the end of a row looks it up by that name.
  .record({
    ".": colour,
    a: colour,
    b: colour,
    c: colour,
    k: colour,
    z: fc.constant(undefined),
    undefined: colour,
  })
  .map((rec) => {
    const out: Colors = {};
    for (const [key, value] of Object.entries(rec)) {
      // leave some keys absent instead of undefined, they must behave the same
      if (value !== undefined) out[key] = value;
    }
    return out;
  });

function expectedPixels(rows: readonly string[], colors: Colors): Map<string, string> {
  const pixels = new Map<string, string>();
  rows.forEach((r, y) => {
    for (let x = 0; x < r.length; x++) {
      const ch = r[x];
      if (ch !== "." && colors[ch]) pixels.set(`${x},${y}`, ch);
    }
  });
  return pixels;
}

test("every coloured pixel is painted exactly once, by the path for its own char, and nothing else is", () => {
  fc.assert(
    fc.property(grid, palette, (rows, colors) => {
      const painted = new Map<string, string>();
      for (const [ch, d] of spritePaths(rows, colors)) {
        for (const { x, y, n } of decode(d)) {
          for (let i = 0; i < n; i++) {
            const key = `${x + i},${y}`;
            assert.ok(!painted.has(key), `pixel ${key} painted twice`);
            painted.set(key, ch);
          }
        }
      }
      assert.deepEqual(painted, expectedPixels(rows, colors));
    }),
    { numRuns: runs(500) },
  );
});

test("segments are maximal runs: no two touching segments of one char on a row", () => {
  fc.assert(
    fc.property(grid, palette, (rows, colors) => {
      for (const d of spritePaths(rows, colors).values()) {
        const segments = decode(d);
        for (const a of segments) {
          for (const b of segments) {
            if (a !== b && a.y === b.y) {
              assert.notEqual(a.x + a.n, b.x, `segments touch on row ${a.y}`);
            }
          }
        }
      }
    }),
    { numRuns: runs(500) },
  );
});

test("a run longer than one pixel is one segment, however long the row", () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 1, max: 40 }), (lead, n) => {
      const rows = [`${".".repeat(lead)}${"a".repeat(n)}`];
      assert.deepEqual([...spritePaths(rows, { a: "red" })], [["a", `M${lead} 0h${n}v1h-${n}z`]]);
    }),
    { numRuns: runs(200) },
  );
});

test("segments come in reading order and keys in order of first paint", () => {
  fc.assert(
    fc.property(grid, palette, (rows, colors) => {
      const paths = spritePaths(rows, colors);
      for (const d of paths.values()) {
        const segments = decode(d);
        for (let i = 1; i < segments.length; i++) {
          const prev = segments[i - 1];
          const next = segments[i];
          assert.ok(prev.y < next.y || (prev.y === next.y && prev.x + prev.n < next.x));
        }
      }
      const firstSeen: string[] = [];
      for (const ch of expectedPixels(rows, colors).values()) {
        if (!firstSeen.includes(ch)) firstSeen.push(ch);
      }
      assert.deepEqual([...paths.keys()], firstSeen);
    }),
    { numRuns: runs(500) },
  );
});

test("keys are exactly the chars that appear and have a colour", () => {
  fc.assert(
    fc.property(grid, palette, (rows, colors) => {
      const want = new Set<string>();
      for (const r of rows) {
        for (const ch of r) if (ch !== "." && colors[ch]) want.add(ch);
      }
      assert.deepEqual(new Set(spritePaths(rows, colors).keys()), want);
    }),
    { numRuns: runs(500) },
  );
});

test("the clear glyph is never painted, even with a colour", () => {
  fc.assert(
    fc.property(grid, (rows) => {
      assert.equal(spritePaths(rows, { ".": "red", a: "red", b: "red", c: "red" }).has("."), false);
    }),
    { numRuns: runs(200) },
  );
});

test("empty grids, empty rows and empty palettes give an empty map", () => {
  fc.assert(
    fc.property(fc.array(fc.constant(""), { maxLength: 6 }), palette, (rows, colors) => {
      assert.equal(spritePaths(rows, colors).size, 0);
    }),
    { numRuns: runs(100) },
  );
  fc.assert(
    fc.property(grid, (rows) => {
      assert.equal(spritePaths(rows, {}).size, 0);
    }),
    { numRuns: runs(100) },
  );
  assert.equal(spritePaths([], { a: "red" }).size, 0);
});

test("spriteScale with fit is max(1, floor(fit / setMax)), and fits the box when it can", () => {
  fc.assert(
    fc.property(
      fc.double({ min: 0.001, max: 5000, noNaN: true }),
      fc.integer({ min: 1, max: 200 }),
      fc.integer({ min: 1, max: 12 }),
      (fit, setMax, scale) => {
        const px = spriteScale(fit, scale, setMax);
        assert.equal(px, Math.max(1, Math.floor(fit / setMax)));
        assert.ok(Number.isInteger(px) && px >= 1);
        if (fit >= setMax) {
          assert.ok(px * setMax <= fit);
          assert.ok((px + 1) * setMax > fit, "one more step would not fit");
        } else {
          assert.equal(px, 1);
        }
      },
    ),
    { numRuns: runs(500) },
  );
});

test("spriteScale without fit returns scale untouched", () => {
  fc.assert(
    fc.property(
      fc.oneof(fc.constant(undefined), fc.constant(0)),
      fc.integer({ min: -5, max: 50 }),
      fc.integer({ min: 1, max: 200 }),
      (fit, scale, setMax) => {
        assert.equal(spriteScale(fit, scale, setMax), scale);
      },
    ),
    { numRuns: runs(200) },
  );
});

test("each real sprite decodes back to its own rows", () => {
  for (const [slug, art] of Object.entries(SPRITES)) {
    const colors: Colors = { k: "var(--ink)", ...art.palette };
    const grid = art.rows.map((r) => Array.from({ length: r.length }, () => "."));
    for (const [ch, d] of spritePaths(art.rows, colors)) {
      for (const { x, y, n } of decode(d)) {
        for (let i = 0; i < n; i++) grid[y][x + i] = ch;
      }
    }
    assert.deepEqual(
      grid.map((r) => r.join("")),
      art.rows,
      `${slug} does not round-trip`,
    );
  }
});
