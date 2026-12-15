import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import fc from "fast-check";
import { mergeFlightScripts } from "../csp-adapter.mjs";
import { runs } from "./fuzz-runs.mjs";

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

const OPEN = "<script>";
const CLOSE = "</script>";
const isFlight = (body) => body.startsWith("self.__next_f.push(");

// Splits a document into attribute-less scripts and the text between them.
function splitBareScripts(html) {
  const parts = [];
  let at = 0;
  for (;;) {
    const start = html.indexOf(OPEN, at);
    const end = start === -1 ? -1 : html.indexOf(CLOSE, start);
    if (end === -1) return [...parts, { text: html.slice(at) }];
    if (start > at) parts.push({ text: html.slice(at, start) });
    parts.push({ body: html.slice(start + OPEN.length, end) });
    at = end + CLOSE.length;
  }
}

// Runs every attribute-less script in order against one fresh global, as a browser would.
function runBareScripts(html) {
  const self = { __next_f: [] };
  const context = vm.createContext({ self });
  for (const { body } of splitBareScripts(html)) {
    if (body !== undefined) vm.runInContext(body, context);
  }
  return JSON.stringify(self.__next_f) + JSON.stringify({ ...self, __next_f: undefined });
}

test("merging is idempotent", () => {
  fc.assert(
    fc.property(document, (html) => {
      const once = mergeFlightScripts(html);
      assert.equal(mergeFlightScripts(once), once);
    }),
    { numRuns: runs(1000) },
  );
});

test("the merged page builds the same __next_f array", () => {
  fc.assert(
    fc.property(document, (html) => {
      assert.equal(runBareScripts(mergeFlightScripts(html)), runBareScripts(html));
    }),
    { numRuns: runs(1000) },
  );
});

test("nothing outside the merged scripts changes", () => {
  fc.assert(
    fc.property(document, (html) => {
      const merged = mergeFlightScripts(html);
      // Markup, attributed scripts and non-Flight bare scripts keep their bytes and order.
      const collapse = (text) =>
        splitBareScripts(text)
          .map((part) => (part.body !== undefined && isFlight(part.body) ? "FLIGHT" : part))
          .filter((part, index, all) => part !== "FLIGHT" || all[index - 1] !== "FLIGHT");
      assert.deepEqual(collapse(merged), collapse(html));
    }),
    { numRuns: runs(1000) },
  );
});

test("no two adjacent Flight push scripts remain", () => {
  fc.assert(
    fc.property(document, (html) => {
      const merged = mergeFlightScripts(html);
      const flights = splitBareScripts(merged).map(
        ({ body }) => body !== undefined && isFlight(body),
      );
      assert.ok(!flights.some((is, index) => is && flights[index + 1]));
      assert.ok(merged.length <= html.length);
    }),
    { numRuns: runs(1000) },
  );
});
