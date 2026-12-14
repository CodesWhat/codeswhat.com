import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { PROJECT_SLUGS } from "../lib/project-slugs.ts";
import { SPECIMEN_EXAMPLES } from "../lib/specimen-examples.ts";
import { companies, people } from "../lib/supporters.ts";
import { THEME_INIT_SCRIPT } from "../lib/theme-init-script.ts";

// Runs the inline script against a stand-in page and returns what it put on <html>.
function initTheme(getItem: () => string | null, matchMedia?: () => { matches: boolean }) {
  const documentElement = {
    dataset: {} as Record<string, string>,
    style: {} as Record<string, string>,
  };
  runInNewContext(THEME_INIT_SCRIPT, {
    document: { documentElement },
    localStorage: { getItem },
    window: { matchMedia },
  });
  assert.equal(documentElement.style.colorScheme, documentElement.dataset.theme);
  return documentElement.dataset.theme;
}

const osDark = () => ({ matches: true });
const osLight = () => ({ matches: false });
const blocked = () => {
  throw new Error("storage is blocked");
};

test("a saved theme beats the OS setting", () => {
  assert.equal(
    initTheme(() => "light", osDark),
    "light",
  );
  assert.equal(
    initTheme(() => "dark", osLight),
    "dark",
  );
});

test("with no saved theme, a junk one or blocked storage, the OS setting decides", () => {
  for (const getItem of [() => null, () => "sepia", blocked]) {
    assert.equal(initTheme(getItem, osDark), "dark");
    assert.equal(initTheme(getItem, osLight), "light");
  }
});

test("the theme falls back to light when the OS setting can't be read", () => {
  assert.equal(initTheme(blocked, undefined), "light");
});

test("every project example belongs to a project page and links to a pinned source", () => {
  const entries = Object.entries(SPECIMEN_EXAMPLES);
  assert.ok(entries.length > 0);
  for (const [slug, example] of entries) {
    assert.ok((PROJECT_SLUGS as readonly string[]).includes(slug), slug);
    assert.ok(example?.excerpt.trim(), slug);
    assert.match(
      example?.sourceUrl ?? "",
      /^https:\/\/github\.com\/CodesWhat\/[\w.-]+\/blob\/[0-9a-f]{40}\/\S+#L\d+(?:-L\d+)?$/,
      slug,
    );
  }
});

test("every listed supporter has a name, a safe link and a logo that exists", () => {
  for (const { name, url, logo } of companies) {
    assert.ok(name.trim());
    assert.equal(new URL(url).protocol, "https:", name);
    assert.match(logo, /^\/supporters\//, name);
    assert.ok(existsSync(new URL(`../public${logo}`, import.meta.url)), name);
  }
  for (const { name, url } of people) {
    assert.ok(name.trim());
    if (url !== undefined) assert.equal(new URL(url).protocol, "https:", name);
  }
});
