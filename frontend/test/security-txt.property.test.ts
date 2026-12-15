import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { buildSecurityTxt } from "../lib/security-txt.ts";
import { runs } from "./fuzz-runs.mjs";

// Property tests for the RFC 9116 security.txt body: a bad Expires makes scanners treat the
// file as invalid. Kept apart from the theme properties so the metadata Stryker target, which
// runs this once per mutant, doesn't pay for the theme script's VM runs.

const DAY_MS = 86_400_000;
const dates = fc.date({
  min: new Date("2000-01-01T00:00:00.000Z"),
  max: new Date("2200-01-01T00:00:00.000Z"),
  noInvalidDate: true,
});

test("security.txt carries the five RFC 9116 fields in order, LF only", () => {
  fc.assert(
    fc.property(dates, (now) => {
      const body = buildSecurityTxt(now);
      assert.ok(body.endsWith("\n"));
      assert.ok(!body.includes("\r"));
      const lines = body.slice(0, -1).split("\n");
      assert.deepEqual(
        lines.map((line) => line.slice(0, line.indexOf(":"))),
        ["Contact", "Expires", "Preferred-Languages", "Canonical", "Policy"],
      );
      for (const line of lines) assert.match(line, /^[A-Za-z-]+: \S.*$/);
    }),
    { numRuns: runs(1000) },
  );
});

test("security.txt Expires is a valid ISO date, after now and under 365 days out", () => {
  fc.assert(
    fc.property(dates, (now) => {
      const line = buildSecurityTxt(now).split("\n")[1];
      assert.ok(line.startsWith("Expires: "));
      const raw = line.slice("Expires: ".length);
      assert.match(raw, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      const expires = new Date(raw).getTime();
      assert.ok(Number.isFinite(expires));
      assert.ok(expires > now.getTime(), "must be in the future");
      assert.ok(expires - now.getTime() < 365 * DAY_MS, "must be under a year out");
    }),
    { numRuns: runs(1000) },
  );
});

test("security.txt Contact is mailto, Canonical is https at the well-known path", () => {
  fc.assert(
    fc.property(dates, (now) => {
      const fields = Object.fromEntries(
        buildSecurityTxt(now)
          .trimEnd()
          .split("\n")
          .map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(": ") + 2)]),
      );
      assert.match(fields.Contact, /^mailto:[^@\s]+@[^@\s]+$/);
      const canonical = new URL(fields.Canonical);
      assert.equal(canonical.protocol, "https:");
      assert.equal(canonical.pathname, "/.well-known/security.txt");
    }),
    { numRuns: runs(1000) },
  );
});
