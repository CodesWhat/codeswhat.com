import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import fc from "fast-check";
import { buildSecurityTxt } from "../lib/security-txt.ts";
import { THEME_INIT_SCRIPT } from "../lib/theme-init-script.ts";
import { runs } from "./fuzz-runs.mjs";

// Property tests for two things the browser trusts blindly: the inline pre-paint theme
// script (it reads localStorage and matchMedia, both of which can misbehave) and the
// RFC 9116 security.txt body (a bad Expires makes scanners treat the file as invalid).

type Saved = { kind: "value"; value: unknown } | { kind: "throws" };
type Media = { kind: "matches"; matches: boolean } | { kind: "throws" } | { kind: "missing" };

const saved: fc.Arbitrary<Saved> = fc.oneof(
  fc
    .constantFrom("light", "dark", " dark", "DARK", "Light", "dark\u0000", "", "system")
    .map((value): Saved => ({ kind: "value", value })),
  fc
    .oneof(
      fc.string(),
      fc.constant(null),
      fc.constant(undefined),
      fc.integer(),
      fc.object(),
      fc.constant({ toString: () => "dark" }),
    )
    .map((value): Saved => ({ kind: "value", value })),
  fc.constant<Saved>({ kind: "throws" }),
);
const media: fc.Arbitrary<Media> = fc.oneof(
  fc.boolean().map((matches): Media => ({ kind: "matches", matches })),
  fc.constant<Media>({ kind: "throws" }),
  fc.constant<Media>({ kind: "missing" }),
);

function runScript(s: Saved, m: Media) {
  const documentElement = {
    dataset: {} as Record<string, unknown>,
    style: {} as Record<string, unknown>,
  };
  const window: Record<string, unknown> = {};
  // Only the dark-scheme query and the "theme" key (ThemeToggle's setItem key) answer, so a
  // script that asks for anything else is caught rather than handed the case's value.
  if (m.kind === "matches") {
    window.matchMedia = (query: string) => ({
      matches: query === "(prefers-color-scheme: dark)" ? m.matches : false,
    });
  }
  if (m.kind === "throws") {
    window.matchMedia = () => {
      throw new Error("matchMedia blocked");
    };
  }
  const localStorage = {
    getItem: (key: string) => {
      if (s.kind === "throws") throw new Error("storage blocked");
      return key === "theme" ? s.value : null;
    },
  };
  vm.runInNewContext(THEME_INIT_SCRIPT, { localStorage, window, document: { documentElement } });
  return documentElement;
}

function expectedTheme(s: Saved, m: Media) {
  if (s.kind === "value" && (s.value === "light" || s.value === "dark")) return s.value;
  return m.kind === "matches" && m.matches ? "dark" : "light";
}

test("theme script never throws and always sets a matching light or dark", () => {
  fc.assert(
    fc.property(saved, media, (s, m) => {
      const el = runScript(s, m);
      assert.ok(
        el.dataset.theme === "light" || el.dataset.theme === "dark",
        String(el.dataset.theme),
      );
      assert.equal(el.style.colorScheme, el.dataset.theme);
    }),
    { numRuns: runs(1000) },
  );
});

test("theme script: exact saved light/dark always wins over matchMedia", () => {
  fc.assert(
    fc.property(fc.constantFrom("light", "dark"), media, (value, m) => {
      assert.equal(runScript({ kind: "value", value }, m).dataset.theme, value);
    }),
    { numRuns: runs(1000) },
  );
});

test("theme script: any other saved value follows matchMedia", () => {
  const other = saved.filter(
    (s) => s.kind === "value" && s.value !== "light" && s.value !== "dark",
  );
  fc.assert(
    fc.property(other, fc.boolean(), (s, matches) => {
      assert.equal(
        runScript(s, { kind: "matches", matches }).dataset.theme,
        matches ? "dark" : "light",
      );
    }),
    { numRuns: runs(1000) },
  );
});

test("theme script: throwing storage behaves like no saved value", () => {
  fc.assert(
    fc.property(media, (m) => {
      const thrown = runScript({ kind: "throws" }, m);
      const none = runScript({ kind: "value", value: null }, m);
      assert.equal(thrown.dataset.theme, none.dataset.theme);
      assert.equal(thrown.dataset.theme, expectedTheme({ kind: "value", value: null }, m));
    }),
    { numRuns: runs(1000) },
  );
});

test("theme script: throwing or missing matchMedia gives light unless saved is exact", () => {
  const broken = fc.constantFrom<Media>({ kind: "throws" }, { kind: "missing" });
  fc.assert(
    fc.property(saved, broken, (s, m) => {
      assert.equal(runScript(s, m).dataset.theme, expectedTheme(s, m));
    }),
    { numRuns: runs(1000) },
  );
});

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
