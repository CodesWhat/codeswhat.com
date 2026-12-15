import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import fc from "fast-check";
import { THEME_INIT_SCRIPT } from "../lib/theme-init-script.ts";
import { runs } from "./fuzz-runs.mjs";

// Property tests for the inline pre-paint theme script. The browser trusts it blindly, and it
// reads localStorage and matchMedia, both of which can throw or return anything.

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
