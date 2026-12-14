import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import fc from "fast-check";
import { mergeFlightScripts } from "../csp-adapter.mjs";

// Property tests for the Flight-script merge. The merge rewrites prerendered HTML on
// disk, so the page must behave exactly as before: same __next_f contents, every
// other byte untouched, and a second pass must change nothing.

// Next escapes `<` in the payload so a string can never contain `</script>`.
const payload = fc
  .array(
    fc.oneof(fc.integer({ min: 0, max: 5 }), fc.string({ unit: "binary" }), fc.constant(null)),
    { maxLength: 3 },
  )
  .map((args) => JSON.stringify(args).replaceAll("<", "\\u003c"));

const flight = payload.map((arg) => `<script>self.__next_f.push(${arg})</script>`);
const otherScript = fc.constantFrom(
  "<script>(self.__next_f=self.__next_f||[]).push([0])</script>",
  "<script>self.theme='dark'</script>",
  "<script>self.__next_f.length</script>",
  "<script> self.__next_f.push([1,'spaced'])</script>",
  "<script>self.__next_f.push([1,'a']);self.n=1</script>",
);
const attributedScript = fc.oneof(
  payload.map((arg) => `<script id="f">self.__next_f.push(${arg})</script>`),
  payload.map((arg) => `<script nonce="x" async>self.__next_f.push(${arg})</script>`),
  fc.constantFrom(
    '<script src="/a.js"></script>',
    '<script type="application/ld+json">{"a":1}</script>',
    '<script type="module">export {}</script>',
  ),
);
const markup = fc.oneof(
  fc.constantFrom("", " ", "\n", "\t", "<div>x</div>", "<!-- c -->", "<p>self.__next_f.push(</p>"),
  fc.string({ unit: "grapheme-ascii" }).map((text) => text.replaceAll("<", "")),
);
const document = fc
  .array(
    fc.oneof(
      { arbitrary: flight, weight: 6 },
      { arbitrary: otherScript, weight: 1 },
      { arbitrary: attributedScript, weight: 1 },
      { arbitrary: markup, weight: 2 },
    ),
    { maxLength: 30 },
  )
  .map((parts) => parts.join(""));

const BARE_SCRIPT = /<script>([\s\S]*?)<\/script>/g;

// Runs every attribute-less script in order against one fresh global, as a browser would.
function runBareScripts(html) {
  const self = { __next_f: [] };
  const context = vm.createContext({ self });
  for (const [, body] of html.matchAll(BARE_SCRIPT)) vm.runInContext(body, context);
  return JSON.stringify(self.__next_f) + JSON.stringify({ ...self, __next_f: undefined });
}

test("merging is idempotent", () => {
  fc.assert(
    fc.property(document, (html) => {
      const once = mergeFlightScripts(html);
      assert.equal(mergeFlightScripts(once), once);
    }),
    { numRuns: 1000 },
  );
});

test("the merged page builds the same __next_f array", () => {
  fc.assert(
    fc.property(document, (html) => {
      assert.equal(runBareScripts(mergeFlightScripts(html)), runBareScripts(html));
    }),
    { numRuns: 1000 },
  );
});

test("nothing outside the merged scripts changes", () => {
  fc.assert(
    fc.property(document, (html) => {
      const merged = mergeFlightScripts(html);
      // Markup, attributed scripts and non-Flight bare scripts keep their bytes and order.
      const keep = (text) =>
        text.replace(BARE_SCRIPT, (script, body) =>
          body.startsWith("self.__next_f.push(") ? "<FLIGHT>" : script,
        );
      const collapse = (text) => keep(text).replace(/(<FLIGHT>)+/g, "<FLIGHT>");
      assert.equal(collapse(merged), collapse(html));
    }),
    { numRuns: 1000 },
  );
});

test("no two adjacent Flight push scripts remain", () => {
  fc.assert(
    fc.property(document, (html) => {
      const merged = mergeFlightScripts(html);
      for (const match of merged.matchAll(BARE_SCRIPT)) {
        if (!match[1].startsWith("self.__next_f.push(")) continue;
        const next = match.index + match[0].length;
        assert.equal(merged.startsWith("<script>self.__next_f.push(", next), false);
      }
      assert.ok(merged.length <= html.length);
    }),
    { numRuns: 1000 },
  );
});
