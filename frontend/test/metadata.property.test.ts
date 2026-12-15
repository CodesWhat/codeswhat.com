import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import {
  DESCRIPTION_MAX,
  DESCRIPTION_MIN,
  projectDescription,
  projectTitle,
  TITLE_MAX,
} from "../lib/project-meta.ts";
import { serializeJsonLd } from "../lib/project-schema.ts";
import { runs } from "./fuzz-runs.mjs";

// Property tests for what search engines and other crawlers read. The JSON-LD goes
// inside a <script> tag on every page, so its output must never be able to end that
// tag or open a comment, whatever text a project's fields hold.

const text = fc.string({ unit: "binary", minLength: 1, maxLength: 120 });

test("JSON-LD never contains < and parses back to the same value", () => {
  fc.assert(
    fc.property(fc.jsonValue({ maxDepth: 4 }), fc.string({ unit: "binary" }), (value, tail) => {
      const input = { value, tail: `${tail}</script><!--` };
      const out = serializeJsonLd(input);
      assert.equal(out.includes("<"), false);
      assert.deepEqual(JSON.parse(out), JSON.parse(JSON.stringify(input)));
    }),
    { numRuns: runs(1000) },
  );
});

const short = fc.string({ unit: "binary", minLength: 1, maxLength: 24 });

// The description switches form at fixed lengths, so most of the runs put one of the
// forms within a couple of characters of a limit.
const project = fc
  .record({
    name: text,
    tagline: text,
    kind: short,
    license: short,
    language: short,
    comingSoon: fc.boolean(),
    retired: fc.boolean(),
    form: fc.constantFrom("plain", "long", "medium", "short", "free"),
    limit: fc.constantFrom(DESCRIPTION_MIN, DESCRIPTION_MAX),
    delta: fc.integer({ min: -2, max: 2 }),
    filler: fc.string({ unit: "binary", minLength: 200, maxLength: 200 }),
    free: text,
  })
  .map(({ form, limit, delta, filler, free, ...p }) => {
    const rest = {
      plain: ` It's open source under ${p.license} and written in ${p.language}.`,
      long: ` It's an open-source ${p.kind} under ${p.license}, written in ${p.language}.`,
      medium: ` Written in ${p.language}, licensed under ${p.license}.`,
      short: ` Licensed under ${p.license}.`,
      free: "",
    }[form];
    const size = Math.max(1, limit - rest.length + delta);
    return { ...p, about: form === "free" ? free : filler.slice(0, size) };
  });

test("a project description starts with what it is and ends a sentence", () => {
  fc.assert(
    fc.property(project, (p) => {
      const out = projectDescription(p);
      assert.ok(out.startsWith(`${p.about} `));
      assert.ok(out.endsWith("."));
    }),
    { numRuns: runs(1000) },
  );
});

test("a released project's description names its license and keeps the language while it fits", () => {
  fc.assert(
    fc.property(project, (p) => {
      fc.pre(!p.comingSoon && !p.retired && p.license !== "All rights reserved");
      const out = projectDescription(p);
      assert.ok(out.slice(p.about.length).includes(p.license));
      const withLanguage = `${p.about} Written in ${p.language}, licensed under ${p.license}.`;
      if (withLanguage.length <= DESCRIPTION_MAX) {
        assert.ok(out.slice(p.about.length).includes(p.language));
      }
      const shortest = `${p.about} Licensed under ${p.license}.`;
      if (shortest.length <= DESCRIPTION_MAX) assert.ok(out.length <= DESCRIPTION_MAX);
      const plain = `${p.about} It's open source under ${p.license} and written in ${p.language}.`;
      if (plain.length >= DESCRIPTION_MIN && plain.length <= DESCRIPTION_MAX) {
        assert.equal(out, plain, "the plain form is used whenever it fits");
      }
    }),
    { numRuns: runs(1000) },
  );
});

test("a project title keeps the name and tagline and drops the site name before going long", () => {
  fc.assert(
    fc.property(text, text, text, (name, tagline, site) => {
      const bare = `${name}: ${tagline}`;
      const out = projectTitle({ name, tagline }, site);
      assert.ok(out.startsWith(bare));
      assert.ok(out === bare || out === `${bare} | ${site}`);
      if (out !== bare) assert.ok(out.length <= TITLE_MAX);
      if (`${bare} | ${site}`.length <= TITLE_MAX) assert.equal(out, `${bare} | ${site}`);
    }),
    { numRuns: runs(1000) },
  );
});
