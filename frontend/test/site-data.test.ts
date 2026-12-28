import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { shotPath } from "../components/catalogue/shot-path.ts";
import { PROJECT_SLUGS } from "../lib/project-slugs.ts";
import { SCREENSHOTS } from "../lib/screenshots.ts";
import { SPECIMEN_EXAMPLES } from "../lib/specimen-examples.ts";
import { SPECIMENS } from "../lib/specimens.ts";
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

test("a project example's install command is one line, as its README gives it", () => {
  for (const [slug, example] of Object.entries(SPECIMEN_EXAMPLES)) {
    if (example?.install === undefined) continue;
    assert.ok(example.install.trim(), slug);
    assert.doesNotMatch(example.install, /[\r\n]/, slug);
  }
  assert.equal(
    SPECIMEN_EXAMPLES.idlescreen?.install,
    "brew install --cask codeswhat/tap/idlescreen",
  );
});

test("a numbered project example starts at step 1 and skips none", () => {
  for (const [slug, example] of Object.entries(SPECIMEN_EXAMPLES)) {
    const lines = example?.excerpt.split("\n") ?? [];
    if (!/^\d+\. /.test(lines[0] ?? "")) continue;
    const steps = lines.flatMap((line) => line.match(/^(\d+)\. /)?.[1] ?? []).map(Number);
    assert.deepEqual(
      steps,
      steps.map((_, index) => index + 1),
      slug,
    );
  }
  assert.match(SPECIMEN_EXAMPLES.idlescreen?.excerpt ?? "", /Register IdleScreen/);
});

test("no project's site is its repository", () => {
  for (const { slug, site, repo } of SPECIMENS) {
    if (site && repo) assert.notEqual(site.replace(/\/$/, ""), repo, slug);
  }
});

// Reads the size from a WebP header: VP8X (extended), VP8L (lossless) or VP8 (lossy).
function webpSize(path: string) {
  const bytes = readFileSync(new URL(`../public${path}`, import.meta.url));
  assert.equal(bytes.toString("latin1", 8, 12), "WEBP", path);
  const chunk = bytes.toString("latin1", 12, 16);
  if (chunk === "VP8X") return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
  if (chunk === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  assert.equal(chunk, "VP8 ", path);
  return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
}

test("every screenshot belongs to a project page and its files match the size the page reserves", () => {
  const entries = Object.entries(SCREENSHOTS);
  assert.ok(entries.length > 0);
  for (const [slug, shot] of entries) {
    assert.ok((PROJECT_SLUGS as readonly string[]).includes(slug), slug);
    assert.ok(shot?.alt.trim(), slug);
    if (shot?.original) {
      const png = readFileSync(new URL(`../public${shot.original.src}`, import.meta.url));
      assert.equal(png.toString("ascii", 1, 4), "PNG");
      assert.equal(png.readUInt32BE(16), shot.original.width);
      assert.equal(png.readUInt32BE(20), shot.height);
      continue;
    }
    assert.deepEqual(webpSize(`/shots/${slug}-1600.webp`), [1600, shot?.height], slug);
    const [width, height] = webpSize(`/shots/${slug}-800.webp`);
    assert.equal(width, 800, slug);
    assert.ok(Math.abs(height - (shot?.height ?? 0) / 2) <= 1, slug);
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

test("every image we ship has a browser cache rule", () => {
  const { headers } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const cached = headers
    .filter((rule: { headers: { key: string; value: string }[] }) =>
      rule.headers.some(({ key, value }) => key === "Cache-Control" && /max-age=[1-9]/.test(value)),
    )
    .map((rule: { source: string }) => new RegExp(`^${rule.source}$`));
  const files = readdirSync(new URL("../public", import.meta.url), { recursive: true })
    .map((file) => `/${file}`)
    .filter((file) => /\.(avif|gif|ico|jpe?g|png|svg|webp)$/.test(file));
  assert.ok(files.some((file) => file.endsWith(".webp")));
  for (const file of files) {
    assert.ok(
      cached.some((source: RegExp) => source.test(file)),
      file,
    );
  }
});

test("each screenshot URL carries a version from the file's own bytes", () => {
  const slugs = Object.entries(SCREENSHOTS)
    .filter(([, shot]) => !shot?.original)
    .map(([slug]) => slug);
  assert.ok(slugs.length > 0);
  for (const slug of slugs) {
    for (const width of [800, 1600] as const) {
      const path = `/shots/${slug}-${width}.webp`;
      const bytes = readFileSync(new URL(`../public${path}`, import.meta.url));
      const version = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
      assert.equal(shotPath(slug, width), `${path}?v=${version}`);
    }
  }
});
