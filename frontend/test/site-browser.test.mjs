import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { chromium, firefox, webkit } from "playwright-core";
import sharp from "sharp";
import { shotPath } from "../components/catalogue/shot-path.ts";
import { spritePath, spriteWidths } from "../components/catalogue/sprite-paths.ts";
import { PROJECT_SLUGS } from "../lib/project-slugs.ts";
import { SCREENSHOTS } from "../lib/screenshots.ts";
import { SPECIMEN_EXAMPLES } from "../lib/specimen-examples.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const nextBin = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));
const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TURNSTILE_SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js";
// Cloudflare's published test credentials. CI builds with the test site key.
const TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000AA";
const TURNSTILE_TEST_SECRET = "1x0000000000000000000000000000000AA";
const TURNSTILE_DUMMY_RESPONSE = "XXXX.DUMMY.TOKEN.XXXX";
const ENGINES = { chromium, firefox, webkit };
// Image bytes on a 390px phone at 3x, about a quarter above what each page measured.
const HOME_BUDGET = 333_000;
const PROJECT_BUDGET = 326_000;
const engineName = process.env.BROWSER_ENGINE || "chromium";
if (!Object.hasOwn(ENGINES, engineName)) {
  throw new Error(`Unknown BROWSER_ENGINE "${engineName}"; expected chromium, firefox or webkit`);
}
let server;
let browser;
let baseUrl;

before(async () => {
  // The server may only reach two externals, and both are local stand-ins. The
  // siteverify stub follows Cloudflare's documented test-secret behaviour: the
  // always-pass secret accepts only the dummy response value and rejects the rest.
  const stubExternalFetch = `globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input);
    if (url === ${JSON.stringify(SITEVERIFY_URL)}) {
      const form = new URLSearchParams(String(init?.body));
      const ok =
        form.get("secret") === ${JSON.stringify(TURNSTILE_TEST_SECRET)} &&
        form.get("response") === ${JSON.stringify(TURNSTILE_DUMMY_RESPONSE)};
      return Response.json(
        ok ? { success: true, "error-codes": [] } : { success: false, "error-codes": ["invalid-input-response"] },
      );
    }
    if (url.startsWith("https://api.emailoctopus.com/")) return Response.json({ id: "stub" }, { status: 201 });
    throw new Error("External fetch is disabled in site tests: " + url);
  };`;
  server = spawn(
    process.execPath,
    [
      "--import",
      `data:text/javascript,${encodeURIComponent(stubExternalFetch)}`,
      nextBin,
      "start",
      "--hostname",
      "127.0.0.1",
      "--port",
      "0",
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
        // fetch is stubbed; the route 503s without provider config
        EMAILOCTOPUS_API_KEY: "test-octopus-key",
        EMAILOCTOPUS_LIST_ID: "test-list-id",
        TURNSTILE_SECRET_KEY: TURNSTILE_TEST_SECRET,
        VERCEL_ENV: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  await new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(
      () => reject(new Error(`Production server did not start:\n${output}`)),
      30_000,
    );
    const read = (data) => {
      output = `${output}${data}`.slice(-8_000);
      const address = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (address && output.includes("Ready in")) {
        baseUrl = address;
        clearTimeout(timer);
        resolve();
      }
    };
    server.stdout.on("data", read);
    server.stderr.on("data", read);
    server.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Production server exited (${code}):\n${output}`));
    });
  });

  const support = await (
    await fetch(`${baseUrl}/support`, { signal: AbortSignal.timeout(10_000) })
  ).text();
  if (!support.includes("https://buy.stripe.com/test_monthly5")) {
    throw new Error(
      "build with `npm run build:test`, the support/Turnstile fixtures are read at build time",
    );
  }

  // Executable overrides and the system Chrome fallback are Chromium-only.
  // Firefox and WebKit use Playwright's own install.
  let executablePath;
  if (engineName === "chromium") {
    const systemChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    executablePath =
      process.env.BROWSER_EXECUTABLE_PATH ||
      (existsSync(chromium.executablePath())
        ? chromium.executablePath()
        : existsSync(systemChrome)
          ? systemChrome
          : undefined);
  }
  browser = await ENGINES[engineName].launch({ headless: true, executablePath });
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    if (server && server.exitCode === null && server.signalCode === null) {
      await new Promise((resolve) => {
        const force = setTimeout(() => server.kill("SIGKILL"), 5_000);
        server.once("exit", () => {
          clearTimeout(force);
          resolve();
        });
        server.kill("SIGTERM");
      });
    }
  }
});

// Each context signs up from its own address, so the signup tests don't share one
// rate-limit bucket (5 a minute per client). Tests that need a specific address
// override the header on their own route.
let nextClient = 0;
async function localPage(t, options = {}) {
  const client = nextClient++;
  const context = await browser.newContext({
    ...options,
    extraHTTPHeaders: {
      "x-forwarded-for": `198.18.${Math.floor(client / 250)}.${(client % 250) + 1}`,
    },
  });
  t.after(() => context.close());
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === baseUrl) return route.continue();
    return route.abort();
  });
  return context.newPage();
}

// Stands in for Cloudflare's api.js, served through the page's real CSP. Modes
// mirror the widget: "pass" hands back the dummy response the always-pass keys
// issue, "reject" hands back a value siteverify refuses, "error" fires the
// error callback, "error-then-pass" errors the first answer (after render returns)
// and passes every later one, "manual" answers only when the test calls
// window.__turnstile.answer("pass" | "error"), "hold" serves the "pass" script only once the
// returned release() is called. Each render, reset and remove is recorded for the assertions.
async function turnstilePage(t, mode, page) {
  page ??= await localPage(t);
  const requests = [];
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await page.context().route(`${TURNSTILE_SCRIPT_URL}**`, async (route) => {
    requests.push(route.request().url());
    if (mode === "hold") await held;
    if (mode === "blocked") return route.abort();
    if (mode === "empty-then-pass" && requests.length === 1) {
      return route.fulfill({
        contentType: "text/javascript",
        body: "/* loads, defines nothing */",
      });
    }
    if (mode === "stall") return new Promise(() => {});
    return route.fulfill({
      contentType: "text/javascript",
      headers: { "cache-control": "no-store" },
      body: `(() => {
        const mode = ${JSON.stringify(mode === "empty-then-pass" || mode === "hold" ? "pass" : mode)};
        const options = [];
        let resets = 0;
        const removed = [];
        let answers = 0;
        const answer = (o) => {
          if (mode === "error") return o["error-callback"]();
          if (mode === "withhold" || mode === "manual") return;
          answers += 1;
          // Like the real widget, the first failure arrives after render returns.
          if (mode === "error-then-pass" && answers === 1) {
            setTimeout(() => {
              o["error-callback"]();
              window.__turnstile.errored = true;
            }, 0);
            return;
          }
          const value = mode === "reject" ? "BAD.RESPONSE" : ${JSON.stringify(TURNSTILE_DUMMY_RESPONSE)};
          setTimeout(() => o.callback(value), 0);
        };
        window.__turnstile = {
          options,
          resets: () => resets,
          removed,
          // "manual" mode: the test decides when the latest widget answers.
          answer(kind) {
            const o = options[options.length - 1];
            if (kind === "error") return o["error-callback"]();
            return o.callback(${JSON.stringify(TURNSTILE_DUMMY_RESPONSE)});
          },
        };
        window.turnstile = {
          render(el, o) {
            options.push(o);
            if (mode === "throw-then-pass" && options.length === 1) throw new Error("render failed");
            answer(o);
            return "widget-" + options.length;
          },
          reset() { resets += 1; answer(options[options.length - 1]); },
          remove(id) { removed.push(id); },
        };
      })();`,
    });
  });
  return { page, requests, release };
}

// The signup's email field, once React is listening to it.
async function signupField(page) {
  const field = page.getByLabel(/A note when something new ships/);
  // Tests that load with "domcontentloaded" can reach the form before React has
  // hydrated it. Input typed then never reaches state, so the submit sees an empty
  // address. React marks a hydrated node with a __reactProps$ key; wait for it.
  const handle = await field.elementHandle();
  await page.waitForFunction(
    (el) => Object.keys(el).some((key) => key.startsWith("__reactProps$")),
    handle,
  );
  return field;
}

async function signup(page, email = "reader@example.com") {
  const field = await signupField(page);
  await field.fill(email);
  await page.getByRole("button", { name: "Notify me" }).click();
}

test("homepage renders the specimen plates and the theme toggle flips and persists", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(baseUrl, { waitUntil: "networkidle" });

  assert.equal(await page.getByRole("heading", { level: 1 }).count(), 1);
  assert.equal(await page.locator("article[aria-labelledby^='plate-']").count(), 11);
  assert.ok(
    await page
      .getByRole("img", { name: /Pixel art of a glossy blue toy whale/ })
      .first()
      .isVisible(),
  );
  assert.equal(await page.locator("canvas").count(), 0, "the 3D scene is gone");
  assert.equal(await page.getByRole("link", { name: "Support", exact: true }).count(), 1);
  assert.equal(
    await page
      .locator("main")
      .getByRole("heading", { name: /Have a project in mind/ })
      .count(),
    1,
  );

  assert.equal(await page.locator("#specimens article h3 + p").count(), 11);
  assert.match(await page.locator("#plate-drydock + p").textContent(), /containers need updates/);
  for (const slug of ["drydock", "mouthtype"]) {
    const example = page.locator(`#services a[href="/projects/${slug}"] img`);
    await example.scrollIntoViewIfNeeded();
    await page.waitForFunction(
      (img) => img.complete && img.naturalWidth > 0,
      await example.elementHandle(),
      { timeout: 5_000 },
    );
    await example.evaluate((img) => img.decode());
    assert.equal(await example.getAttribute("alt"), SCREENSHOTS[slug].alt);
    assert.equal(await example.getAttribute("src"), shotPath(slug, 800));
  }
  const theme = () => page.locator("html").getAttribute("data-theme");
  const initial = await theme();
  assert.ok(initial === "light" || initial === "dark");
  const toggle = page.getByRole("button", { name: /toggle light and dark theme/i });
  await toggle.click();
  const flipped = initial === "dark" ? "light" : "dark";
  await page.waitForFunction((want) => document.documentElement.dataset.theme === want, flipped, {
    timeout: 5_000,
  });
  assert.equal(await page.evaluate(() => localStorage.getItem("theme")), flipped);
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await theme(), flipped, "the saved theme survives a reload");
  assert.deepEqual(errors, []);
});

test("pages opened before the WebP migration can still fetch their PNGs", async () => {
  // These URLs shipped in #271. Keep this list independent of the current roster.
  // Pair each shipped URL version with the SHA-256 of its PNG at 29f4ee5.
  const originals = {
    drydock: ["0548a72cc331", "8a49a5bebe2953cfdc3ac04005a72741d3ea0f0c14f43a01f1dbbbc7a5cbea13"],
    sockguard: ["09cb347909e8", "298b9919b6535a983547e10fc6f6e8bbd78083030ece795565dd4c536e08f2b1"],
    portwing: ["6ea0830dcf91", "f8ec9b2916d4e83974a8426bd2c2c5e8f26460b433c15da906ee6e029019efb9"],
    "portkey-admin-mcp": [
      "4fded1d8339f",
      "ab0912cc40b0d3881bb8a5efb6ebbda98df2325eb31cecece44ae33f3c9c3229",
    ],
    mouthtype: ["1bd68d773d87", "9640ae3fc8228ea16aad7b4c047a6c207073adcbb8f51ae79ed7c2e41da6d69c"],
    idlescreen: [
      "b42af8e30f4d",
      "f616d9bbb52c75ec698fa025731e63fd5538ba0c54f3970e6095322f86a205a5",
    ],
    careerrat: ["b1dfc931d815", "aa6597ec7f9cd619e59c4a697348848d4b3377ebfb1592d9452b2d2b4b0a4d67"],
    "systema-machinae": [
      "812521a6844f",
      "15e1a295b385cd48b06e89c70fe7efd684c2d775eabeaf52e45d9df1d5657c18",
    ],
    dilated: ["69b9d3f9e5fe", "e25bedb6a7f734cfb7dda04d7e3a36803be68a2a650ba9d9d7bcdf8568abcedb"],
    "conga-crawler": [
      "c021dc9e56ba",
      "5e5da0653c41ede6614348534e0269693467420a7a9ed7c5e2eebc47f7dbf734",
    ],
    coin: ["5a7409306fe2", "cc6fd2b566d617a7698e1cfe96591b9b5544efd9c9ef6eb1042773cb2360bbf1"],
  };
  assert.equal(Object.keys(originals).length, 11);
  for (const [slug, [version, digest]] of Object.entries(originals)) {
    const path = `/sprites/${slug}.png`;
    const response = await fetch(`${baseUrl}${path}?v=${version}`, {
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("content-type"), "image/png", path);
    const png = readFileSync(new URL(`../public${path}`, import.meta.url));
    const body = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(body, png, path);
    assert.equal(createHash("sha256").update(png).digest("hex"), digest, path);
  }
});

const spriteFile = (name) => readFileSync(new URL(`../public/sprites/${name}`, import.meta.url));

function spriteUrls(slug) {
  const src = spritePath(slug, spriteFile(`${slug}.webp`));
  const copies = spriteWidths(slug).map((width) => ({
    width,
    url: spritePath(slug, spriteFile(`${slug}-${width}.webp`), width),
  }));
  return { src, candidates: [...copies, { width: 1254, url: src }] };
}

// Lazy images only fetch once they're near the screen. Returns what the browser chose.
async function shownSprite(image) {
  await image.scrollIntoViewIfNeeded();
  const handle = await image.elementHandle();
  await image
    .page()
    .waitForFunction((img) => img.complete && img.naturalWidth > 0, handle, { timeout: 5_000 });
  return image.evaluate(async (img) => {
    await img.decode();
    const chosen = new URL(img.currentSrc);
    return {
      url: chosen.pathname + chosen.search,
      // Layout width: the tilted cards widen the bounding box.
      shown: img.offsetWidth,
      rendering: getComputedStyle(img).imageRendering,
    };
  });
}

test("every sprite copy is served, square and versioned by its own bytes", async () => {
  for (const slug of ["coin", ...PROJECT_SLUGS]) {
    for (const { width, url } of spriteUrls(slug).candidates) {
      const response = await fetch(`${baseUrl}${url}`, {
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      assert.equal(response.status, 200, url);
      assert.equal(response.headers.get("content-type"), "image/webp", url);
      const body = Buffer.from(await response.arrayBuffer());
      assert.deepEqual(body, spriteFile(url.slice("/sprites/".length).split("?")[0]), url);
      const { width: actual, height } = await sharp(body).metadata();
      assert.deepEqual([actual, height], [width, width], url);
    }
  }
});

test("catalogue and project pages offer sized copies beside the full-resolution artwork", {
  timeout: 60_000,
}, async (t) => {
  const page = await localPage(t);
  await page.goto(baseUrl);
  // `loading` lists one entry per place the sprite appears, in page order.
  async function check(slug, loading) {
    const { src, candidates } = spriteUrls(slug);
    const images = page.locator(`img[src="${src}"]`);
    assert.equal(await images.count(), loading.length, slug);
    for (const [i, image] of (await images.all()).entries()) {
      const { srcset, sizes, width, ...attributes } = await image.evaluate((img) => ({
        srcset: img.getAttribute("srcset"),
        sizes: img.getAttribute("sizes"),
        width: Number(img.getAttribute("width")),
        loading: img.getAttribute("loading"),
        priority: img.getAttribute("fetchpriority"),
      }));
      assert.equal(sizes, `${width}px`, slug);
      const offered = candidates.filter((c) => c.width >= width * 2);
      assert.equal(srcset, offered.map((c) => `${c.url} ${c.width}w`).join(", "), slug);
      const expected = loading[i];
      assert.equal(attributes.loading, expected === "lazy" ? "lazy" : null, `${slug} ${i}`);
      assert.equal(attributes.priority, expected === "high" ? "high" : null, `${slug} ${i}`);
      const { url, rendering } = await shownSprite(image);
      assert.ok(
        offered.some((c) => c.url === url),
        `${slug}: ${url}`,
      );
      assert.equal(rendering, "auto", slug);
    }
  }
  await check("coin", ["eager"]);
  for (const slug of PROJECT_SLUGS) await check(slug, ["eager", "lazy"]);
  for (const slug of PROJECT_SLUGS) {
    await page.goto(new URL(`/projects/${slug}`, baseUrl).href);
    await check(slug, ["high"]);
  }
});

test("the browser picks a sprite with at least one image pixel per screen pixel", {
  timeout: 120_000,
}, async (t) => {
  const widths = new Map(
    ["coin", ...PROJECT_SLUGS].flatMap((slug) =>
      spriteUrls(slug).candidates.map((c) => [c.url, c.width]),
    ),
  );
  const paths = ["/", ...PROJECT_SLUGS.map((slug) => `/projects/${slug}`)];
  for (const deviceScaleFactor of [1, 2, 3]) {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      // A fresh context each time, so a larger copy from another size isn't reused.
      const page = await localPage(t, { deviceScaleFactor, viewport });
      for (const path of viewport.width === 390 ? paths.slice(0, 2) : paths) {
        await page.goto(`${baseUrl}${path}`);
        const images = await page.locator('img[src^="/sprites/"]').all();
        assert.equal(images.length, path === "/" ? 23 : 2, path);
        for (const image of images) {
          const { url, shown } = await shownSprite(image);
          assert.ok(
            widths.get(url) >= Math.floor(shown * deviceScaleFactor),
            `${path} at ${deviceScaleFactor}x: ${url} is too small for ${shown}px`,
          );
        }
      }
    }
  }
});

// Chromium only: each engine starts lazy images at its own distance from the screen,
// so one byte budget can't hold for all three.
test("a phone's first load stays inside its image budget", {
  timeout: 30_000,
  skip: engineName !== "chromium" && "lazy-load distances differ by engine",
}, async (t) => {
  for (const [path, budget] of [
    ["/", HOME_BUDGET],
    ["/projects/drydock", PROJECT_BUDGET],
  ]) {
    const page = await localPage(t, {
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    const images = [];
    page.on("requestfinished", (request) => {
      if (request.resourceType() === "image") images.push(request.sizes());
    });
    await page.goto(`${baseUrl}${path}`, { waitUntil: "networkidle" });
    const bytes = (await Promise.all(images)).reduce((sum, s) => sum + s.responseBodySize, 0);
    t.diagnostic(`${path}: ${images.length} images, ${bytes} bytes`);
    assert.ok(bytes > 0, `${path}: no images measured`);
    assert.ok(bytes <= budget, `${path}: ${bytes} image bytes, budget ${budget}`);
  }
});

test("the theme toggle goes both ways, even when the browser won't save it", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new Error("storage is off");
    };
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const toggle = page.getByRole("button", { name: /toggle light and dark theme/i });
  for (const theme of ["dark", "light"]) {
    await toggle.click();
    assert.deepEqual(
      await page.evaluate(() => [
        document.documentElement.dataset.theme,
        document.documentElement.style.colorScheme,
      ]),
      [theme, theme],
    );
  }
  assert.deepEqual(errors, []);
});

test("the primary navigation marks Support only while its page is current", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  await page.goto(`${baseUrl}/support`, { waitUntil: "networkidle" });
  const nav = page.getByRole("navigation", { name: "Primary" });
  const support = nav.getByRole("link", { name: "Support", exact: true });
  assert.equal(await support.getAttribute("aria-current"), "page");
  assert.equal(
    await support.evaluate((link) => getComputedStyle(link).textDecorationLine),
    "underline",
  );
  assert.equal(
    await support.evaluate((link) => getComputedStyle(link).color),
    await nav
      .getByRole("link", { name: "Specimens" })
      .evaluate((link) => getComputedStyle(link).color),
  );

  await nav.getByRole("link", { name: "Specimens" }).click();
  await page.waitForURL(`${baseUrl}/#specimens`);
  assert.equal(await nav.locator('[aria-current="page"]').count(), 0);
  assert.equal(await support.evaluate((link) => getComputedStyle(link).textDecorationLine), "none");
  await support.click();
  await page.waitForURL(`${baseUrl}/support`);
  await page.waitForFunction(
    () => document.querySelector('nav a[href="/support"]')?.getAttribute("aria-current") === "page",
  );
  await page.goBack();
  await page.waitForURL(`${baseUrl}/#specimens`);
  await page.waitForFunction(() => !document.querySelector('nav [aria-current="page"]'));
});

test("catalogue link targets and mono labels remain readable on desktop and mobile", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    for (const path of ["/", "/support", "/projects/sockguard"]) {
      await page.goto(`${baseUrl}${path}`, { waitUntil: "networkidle" });
      const github = page
        .locator("footer")
        .getByRole("link", { name: "GitHub (opens in a new tab)", exact: true });
      if (path === "/") {
        const labels = page.locator('figure a[href^="#plate-"] span');
        assert.equal(await labels.count(), 11);
        assert.ok(
          await labels.evaluateAll((nodes) =>
            nodes.every(
              (node) =>
                getComputedStyle(node).opacity === "1" && node.getBoundingClientRect().width > 0,
            ),
          ),
        );
      }
      const targets = [github];
      if (path === "/support") targets.push(page.getByRole("link", { name: "tier", exact: true }));
      for (const target of targets) {
        const box = await target.boundingBox();
        assert.ok(
          box && box.width >= 24 && box.height >= 24,
          `${path}: link target must be at least 24px in both dimensions`,
        );
      }
      const smallLabels = await page.locator("header, main, footer").evaluateAll((regions) =>
        regions.flatMap((region) =>
          [...region.querySelectorAll("*")]
            .filter((element) => {
              const style = getComputedStyle(element);
              const box = element.getBoundingClientRect();
              return (
                box.width > 1 &&
                box.height > 1 &&
                element.textContent?.trim() &&
                style.fontFamily.includes("mono") &&
                Number.parseFloat(style.fontSize) < 12
              );
            })
            .map((element) => element.textContent.trim().slice(0, 60)),
        ),
      );
      assert.deepEqual(smallLabels, [], `${path}: mono labels must be at least 12px`);
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `${path}: no horizontal overflow`,
      );
    }
  }
});

// A README written as prose is rendered, so compare it with the Markdown syntax taken out.
async function assertRenderedMarkdown(row, slug, format, excerpt, install) {
  const plain = (markdown) => markdown.replaceAll("**", "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  const commands = install ? 1 : 0;
  assert.equal(await row.locator("pre").count(), commands, `${slug}: prose isn't shown as code`);
  // An install command sits above the prose, so the prose is what follows it.
  const body = row.locator(install ? "dd > pre:first-child + *" : "dd > :first-child");
  if (format === "steps") {
    assert.equal(await body.evaluate((el) => el.tagName), "OL", slug);
    const items = await body.locator("> li").allTextContents();
    assert.equal(items.length, excerpt.match(/^\d+\. /gm).length, `${slug}: step count`);
    assert.deepEqual(
      items,
      excerpt.split("\n").map((line) => plain(line.replace(/^\d+\. /, ""))),
      slug,
    );
    const marker = await body.evaluate((el) => {
      const style = getComputedStyle(el);
      return { type: style.listStyleType, inset: Number.parseFloat(style.paddingLeft) };
    });
    assert.equal(marker.type, "decimal", `${slug}: numbered`);
    assert.ok(marker.inset >= 24, `${slug}: the numbers sit inside the panel`);
  } else {
    assert.equal(await body.evaluate((el) => el.tagName), "P", slug);
    assert.equal(await body.textContent(), plain(excerpt).replaceAll("\n", " "), slug);
  }
  // innerText, because the claim is about what a visitor sees.
  assert.doesNotMatch(await row.locator("dd").innerText(), /\*\*|\]\(/, `${slug}: no raw Markdown`);
  assert.deepEqual(
    await body.locator("strong").allTextContents(),
    [...excerpt.matchAll(/\*\*([^*]+)\*\*/g)].map((match) => match[1]),
    `${slug}: bold`,
  );
  const links = await body.locator("a").evaluateAll((anchors) =>
    anchors.map((a) => ({
      text: a.textContent,
      href: a.getAttribute("href"),
      height: a.getBoundingClientRect().height,
    })),
  );
  assert.deepEqual(
    links.map(({ text, href }) => [text, href]),
    [...excerpt.matchAll(/\[([^\]]+)\]\((https:[^)]+)\)/g)].map(([, text, href]) => [text, href]),
    `${slug}: links`,
  );
  for (const { height } of links) assert.ok(height >= 24, `${slug}: link target height`);
}

test("field notes show attributed README excerpts and leave unsourced examples absent", {
  timeout: 30_000,
}, async (t) => {
  const page = await localPage(t);
  await page.setViewportSize({ width: 390, height: 844 });
  const examples = [
    ["sockguard", "rules:"],
    ["drydock", "    environment:"],
    ["portwing", "# Download the hardened compose file and its sockguard policy"],
    ["portkey-admin-mcp", "PORTKEY_API_KEY=your_key \\"],
    [
      "mouthtype",
      "1. Download the signed, notarized DMG from [mouthtype.app/download](https://mouthtype.app/download).",
      "steps",
    ],
    [
      "idlescreen",
      "Open IdleScreen and click **Finish Mac Setup** in the gallery. In **General**,",
      "paragraph",
    ],
    ["careerrat", "careerrat next          # show the next useful agent-led workflow"],
    [
      "dilated",
      "1. Download the signed, notarized DMG from [dilated.app](https://dilated.app/download/file).",
      "steps",
    ],
  ];
  const installs = { idlescreen: "brew install --cask codeswhat/tap/idlescreen" };
  for (const [slug, firstLine, format = "code"] of examples) {
    await page.goto(`${baseUrl}/projects/${slug}`, { waitUntil: "networkidle" });
    const row = page.locator("dl > div").filter({ hasText: "Specimen in use" });
    assert.equal(await row.count(), 1, `${slug}: an example belongs in the field notes`);
    const { excerpt } = SPECIMEN_EXAMPLES[slug];
    const lines = excerpt.split("\n");
    assert.equal(lines[0], firstLine, slug);
    const install = installs[slug];
    if (install) {
      const command = row.locator("dd > :first-child");
      assert.equal(await command.evaluate((el) => el.tagName), "PRE", `${slug}: install is code`);
      assert.equal(await command.locator("> code").textContent(), install, slug);
      const shown = (await row.textContent()).split(install).length - 1;
      assert.equal(shown, 1, `${slug}: the install command appears once`);
    }
    if (format === "code") {
      const rendered = await row.locator("pre code").textContent();
      assert.equal(rendered, excerpt, `${slug}: complete rendered excerpt`);
    } else {
      await assertRenderedMarkdown(row, slug, format, excerpt, install);
    }
    assert.ok(lines.length >= 3 && lines.length <= 6, `${slug}: a short excerpt`);
    const source = row.getByRole("link", { name: "Read the full README" });
    const sourceUrl = await source.getAttribute("href");
    assert.equal(sourceUrl, SPECIMEN_EXAMPLES[slug].sourceUrl, `${slug}: exact source URL`);
    const [, start, end] = sourceUrl.match(/#L(\d+)-L(\d+)$/);
    // An install range also covers the command, its closing fence and a blank line.
    const sourced = lines.length + (install ? 3 : 0);
    assert.equal(Number(end) - Number(start) + 1, sourced, `${slug}: source range length`);
    assert.match(
      await source.getAttribute("href"),
      new RegExp(
        `^https://github\\.com/CodesWhat/${slug}/blob/[a-f0-9]{40}/README\\.md#L\\d+-L\\d+$`,
      ),
    );
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `${slug}: excerpt wraps on mobile`,
    );
  }
  await page.goto(`${baseUrl}/projects/systema-machinae`, { waitUntil: "networkidle" });
  assert.equal(
    await page.getByText("Specimen in use", { exact: true }).count(),
    0,
    "Systema has no verified public README excerpt",
  );
});

test("claudeline's field notes lead with its repository and show the install command", {
  timeout: 30_000,
}, async (t) => {
  const page = await localPage(t);
  const background = (name) =>
    page
      .getByRole("link", { name, exact: true })
      .evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.goto(`${baseUrl}/projects/drydock`, { waitUntil: "networkidle" });
  const primary = await background("Visit the site (opens in a new tab)");
  assert.notEqual(
    await background("Repository (opens in a new tab)"),
    primary,
    "a project with a site keeps it first",
  );

  await page.goto(`${baseUrl}/projects/claudeline`, { waitUntil: "networkidle" });
  assert.equal(await page.getByRole("link", { name: /Visit the site/ }).count(), 0);
  assert.equal(await background("Repository (opens in a new tab)"), primary);
  assert.notEqual(await background("Releases (opens in a new tab)"), primary);

  const { install, excerpt, sourceUrl } = SPECIMEN_EXAMPLES.claudeline;
  const row = page.locator("dl > div").filter({ hasText: "Specimen in use" });
  assert.equal(
    install,
    "curl -fsSL https://raw.githubusercontent.com/CodesWhat/claudeline/main/install.sh | bash",
  );
  assert.deepEqual(await row.locator("pre code").allTextContents(), [install, excerpt]);
  assert.equal(
    await row.getByRole("link", { name: "Read the full README" }).getAttribute("href"),
    sourceUrl,
  );

  const shot = page.getByRole("img", { name: SCREENSHOTS.claudeline.alt, exact: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.ok(await shot.isVisible(), "the screenshot shows on a wide screen");
  await page.setViewportSize({ width: 375, height: 812 });
  assert.equal(await shot.isVisible(), false, "too small to read on a phone");
  assert.ok(await row.getByText(excerpt.split("\n")[0]).isVisible(), "the text sample stays");

  await page.goto(`${baseUrl}/projects/dilated`, { waitUntil: "networkidle" });
  const other = page.getByRole("img", { name: SCREENSHOTS.dilated.alt, exact: true });
  assert.ok(await other.isVisible(), "other screenshots stay on a phone");
});

test("an odd item out is centred in the collection and Commissions spans its own row", {
  timeout: 30_000,
}, async (t) => {
  const page = await localPage(t);
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    // Layout offsets, because the figure's card is tilted and bounding boxes aren't.
    const rows = await page.locator('figure a[href^="#plate-"]').evaluateAll((links) => {
      const grid = links[0].parentElement;
      const rows = new Map();
      for (const link of links) {
        const bottom = link.offsetTop + link.offsetHeight;
        const left = link.offsetLeft - grid.offsetLeft;
        if (!rows.has(bottom)) rows.set(bottom, []);
        rows.get(bottom).push({
          left,
          right: grid.offsetWidth - left - link.offsetWidth,
          width: link.offsetWidth,
        });
      }
      return [...rows.values()];
    });
    const columns = width === 1280 ? 4 : 3;
    assert.equal(rows[0].length, columns, `${width}px`);
    const last = rows.at(-1);
    assert.ok(last.length < columns, `${width}px: the last row is short`);
    assert.ok(Math.abs(last[0].left - last.at(-1).right) <= 1, `${width}px: centred`);
    assert.ok(Math.abs(last[0].width - rows[0][0].width) <= 1, `${width}px: same item width`);
    assert.ok(
      rows[0][0].left <= 1 && rows[0].at(-1).right <= 1,
      `${width}px: full rows fill the grid`,
    );
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  const note = page.locator("#specimens ul > li").last();
  assert.match(await note.textContent(), /Commissions/);
  const [position, noteWidth, listWidth] = await note.evaluate((li) => [
    li.parentElement.children.length,
    li.getBoundingClientRect().width,
    li.parentElement.getBoundingClientRect().width,
  ]);
  assert.equal(position % 2, 0);
  assert.ok(Math.abs(noteWidth - listWidth) <= 1, `${noteWidth} of ${listWidth}`);
});

test("field notes say what a project runs on, and leave the row out for a website", {
  timeout: 30_000,
}, async (t) => {
  const page = await localPage(t);
  const row = page.locator("dl > div").filter({ has: page.getByText("Runs on", { exact: true }) });
  await page.goto(`${baseUrl}/projects/dilated`, { waitUntil: "networkidle" });
  assert.equal(await row.locator("dd").textContent(), "Apple silicon Macs, macOS 26 or later");

  // IdleScreen's README names macOS 26 and calls 27 untested.
  await page.goto(`${baseUrl}/projects/idlescreen`, { waitUntil: "networkidle" });
  assert.equal(await row.locator("dd").textContent(), "Apple silicon Macs, macOS 26");

  await page.goto(`${baseUrl}/projects/systema-machinae`, { waitUntil: "networkidle" });
  assert.equal(await page.getByText("Handling", { exact: true }).count(), 1);
  assert.equal(await row.count(), 0);
});

test("field notes say where to get help", { timeout: 30_000 }, async (t) => {
  const page = await localPage(t);
  const help = page.locator("dl > div").filter({ has: page.getByText("Help", { exact: true }) });
  for (const [slug, text, href] of [
    [
      "drydock",
      "Report a bug or ask a question on GitHub",
      "https://github.com/CodesWhat/drydock/issues",
    ],
    ["conga-crawler", "Email me a bug or a question", "mailto:hello@codeswhat.com"],
    [
      "careerrat",
      "There won't be any more fixes, but you can still get the last version. Last release on GitHub",
      "https://github.com/CodesWhat/careerrat/releases/latest",
    ],
  ]) {
    await page.goto(`${baseUrl}/projects/${slug}`);
    assert.equal(await help.locator("dd").textContent(), text);
    assert.equal(await help.getByRole("link").getAttribute("href"), href);
  }
});

test("project screenshots load at the size the page reserved for them", {
  timeout: 60_000,
}, async (t) => {
  const page = await localPage(t);
  const shots = Object.entries(SCREENSHOTS);
  assert.equal(shots.length, 6);
  for (const [slug, shot] of shots) {
    await page.goto(`${baseUrl}/projects/${slug}`, { waitUntil: "networkidle" });
    const image = page.getByRole("img", { name: shot.alt, exact: true });
    await image.scrollIntoViewIfNeeded();
    await image.evaluate((img) => img.decode());
    const [reserved, actual] = await image.evaluate((img) => [
      Number(img.getAttribute("width")) / Number(img.getAttribute("height")),
      img.naturalWidth / img.naturalHeight,
    ]);
    assert.ok(Math.abs(reserved / actual - 1) < 0.01, `${slug}: ${reserved} vs ${actual}`);
    if (!shot.original) {
      const [small, large] = [shotPath(slug, 800), shotPath(slug, 1600)];
      assert.equal(await image.getAttribute("src"), large, slug);
      assert.equal(await image.getAttribute("srcset"), `${small} 800w, ${large} 1600w`, slug);
    }
  }
  await page.goto(`${baseUrl}/projects/sockguard`, { waitUntil: "networkidle" });
  assert.equal(await page.locator('img[src^="/shots/"]').count(), 0);
});

test("already-open Dilated pages can still fetch the previous screenshots", async () => {
  // Pages served before the Overview update can still lazy-load either WebP from 684b263,
  // and pages served before the Awake capture can still load the Overview PNG.
  for (const [path, digest, type = "image/webp"] of [
    [
      "/shots/dilated-c7510316.png",
      "0ae27dd74491ffee50b6f76eca424deb9eba8fe1eb3dee1017007ff49a820742",
      "image/png",
    ],
    ["/shots/dilated-800.webp", "75b74352078a737c3feb21a407f88002e46e2c6a46c9d778576550a084571194"],
    [
      "/shots/dilated-1600.webp",
      "816befd3817265b13f9a01e125a6185e6893b7ba8a7e347428abcd60cdcbcb7e",
    ],
  ]) {
    const response = await fetch(`${baseUrl}${path}`, {
      signal: AbortSignal.timeout(5000),
      redirect: "error",
    });
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("content-type"), type, path);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(createHash("sha256").update(bytes).digest("hex"), digest, path);
  }
});

test("light is the default paper when the system has no dark preference", {
  timeout: 15_000,
}, async (t) => {
  const context = await browser.newContext({ colorScheme: "light" });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  const dark = await browser.newContext({ colorScheme: "dark" });
  t.after(() => dark.close());
  const darkPage = await dark.newPage();
  await darkPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
  assert.equal(await darkPage.locator("html").getAttribute("data-theme"), "dark");
});

test("a dark system preference still wins when storage is blocked", {
  timeout: 15_000,
}, async (t) => {
  const context = await browser.newContext({ colorScheme: "dark" });
  t.after(() => context.close());
  await context.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("blocked", "SecurityError");
      },
    });
  });
  const page = await context.newPage();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
});

test("a project page renders its specimen and unknown slugs 404", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  const response = await page.goto(`${baseUrl}/projects/drydock`, { waitUntil: "networkidle" });
  assert.equal(response.status(), 200);
  assert.equal(await page.getByRole("heading", { level: 1 }).textContent(), "Drydock");
  assert.ok(await page.getByText("Balaena siccata").first().isVisible());
  const missing = await fetch(`${baseUrl}/projects/not-a-project`, {
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(missing.status, 404);
});

// The support links are baked in at build time by `npm run build:test`
// (scripts/build-test.mjs): monthly-5 and once-50 are the buy.stripe.com/test_* URLs
// asserted here and monthly-10 is an insecure http link the page must drop.
test("a project with a repository links its releases, and one without doesn't", {
  timeout: 30_000,
}, async (t) => {
  const page = await localPage(t);
  await page.goto(`${baseUrl}/projects/drydock`, { waitUntil: "networkidle" });
  const releases = page.getByRole("link", { name: "Releases (opens in a new tab)", exact: true });
  assert.equal(
    await releases.getAttribute("href"),
    "https://github.com/CodesWhat/drydock/releases",
  );
  for (const label of ["Repository", "Releases", "Docs"]) {
    const name = `${label} (opens in a new tab)`;
    const link = page.getByRole("link", { name, exact: true });
    assert.equal(await link.getAttribute("target"), "_blank", label);
  }
  assert.equal(await page.getByRole("list", { name: "License, language and type" }).count(), 1);

  await page.goto(`${baseUrl}/projects/systema-machinae`, { waitUntil: "networkidle" });
  assert.equal(await page.getByRole("link", { name: "Visit the site" }).count(), 1);
  assert.equal(await releases.count(), 0);
});

test("an unknown address gets a page with a way back", { timeout: 30_000 }, async (t) => {
  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  const response = await page.goto(`${baseUrl}/no-such-page`);
  assert.equal(response.status(), 404);
  assert.equal(await page.title(), "Page not found | CodesWhat");
  assert.match(
    await page.locator('meta[name="robots"]').first().getAttribute("content"),
    /noindex/,
  );
  await page.getByRole("heading", { level: 1, name: "Nothing filed here." }).waitFor();
  await page.getByRole("link", { name: "Back to the catalogue" }).click();
  await page.waitForURL(`${baseUrl}/`);
});

// WCAG relative luminance of an rgb() string or an [r, g, b] array.
function luminance(color) {
  const channels = typeof color === "string" ? color.match(/\d+/g) : color;
  const [r, g, b] = channels.map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

test("the focus ring stands out from the page in both themes", { timeout: 30_000 }, async (t) => {
  for (const colorScheme of ["light", "dark"]) {
    const context = await browser.newContext({ colorScheme });
    t.after(() => context.close());
    const page = await context.newPage();
    await page.goto(`${baseUrl}/`);
    await page.locator("header button").focus();
    // A key press makes the browser treat the focus as keyboard focus.
    await page.keyboard.press("Shift");
    const colors = await page.evaluate(() => {
      const { outlineColor, outlineStyle, outlineWidth } = getComputedStyle(document.activeElement);
      const probe = document.createElement("i");
      document.querySelector("main").append(probe);
      const surfaces = ["--paper", "--panel"].map((name) => {
        probe.style.color = `var(${name})`;
        return getComputedStyle(probe).color;
      });
      return { outline: `${outlineStyle} ${outlineWidth}`, ring: outlineColor, surfaces };
    });
    assert.equal(colors.outline, "solid 2px", colorScheme);
    for (const surface of colors.surfaces) {
      const [dark, light] = [luminance(colors.ring), luminance(surface)].sort((a, b) => a - b);
      const ratio = (light + 0.05) / (dark + 0.05);
      assert.ok(ratio >= 3, `${colorScheme}: ring on ${surface} is ${ratio.toFixed(2)}:1`);
    }
  }
});

// Every page, for the tests that visit all of them.
const PAGE_PATHS = [
  "/",
  "/support",
  ...PROJECT_SLUGS.map((slug) => `/projects/${slug}`),
  "/no-such-page",
];

// axe can't judge text on the dotted and highlighted backgrounds, so it doesn't report those.
for (const [colorScheme, width] of [
  ["light", 1280],
  ["dark", 375],
]) {
  test(`every page passes the accessibility checks (${colorScheme}, ${width}px)`, {
    timeout: 120_000,
  }, async (t) => {
    const axe = readFileSync(
      new URL("../node_modules/axe-core/axe.min.js", import.meta.url),
      "utf8",
    );
    // bypassCSP only lets axe in. The policy has its own tests.
    const context = await browser.newContext({
      bypassCSP: true,
      colorScheme,
      reducedMotion: "reduce",
      viewport: { width, height: 900 },
    });
    t.after(() => context.close());
    for (const path of PAGE_PATHS) {
      const page = await context.newPage();
      await page.goto(`${baseUrl}${path}`);
      await page.evaluate(axe);
      const violations = await page.evaluate(async () => {
        const { violations } = await globalThis.axe.run(document);
        return violations.flatMap(({ id, nodes }) => nodes.map(({ target }) => `${id}: ${target}`));
      });
      assert.deepEqual(violations, [], path);
      await page.close();
    }
  });
}

// One page to navigate from path to path. bypassCSP only lets the tests inject
// into it, and nothing but the local server is reachable.
async function auditPage(t, colorScheme, width, options = {}) {
  const context = await browser.newContext({
    ...options,
    bypassCSP: true,
    colorScheme,
    reducedMotion: "reduce",
    viewport: { width, height: 900 },
  });
  t.after(() => context.close());
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === baseUrl) return route.continue();
    return route.abort();
  });
  return context.newPage();
}

// Hides every glyph without moving anything or repainting a background.
// `color` stays, so currentColor borders and backgrounds don't change.
const HIDE_TEXT = `*, *::before, *::after {
  -webkit-text-fill-color: transparent !important;
  -webkit-text-stroke-color: transparent !important;
  text-decoration-color: transparent !important;
  text-shadow: none !important;
  transition: none !important;
}`;

// One element's own text at a time is painted in a colour far from every
// background, to find which pixels its glyphs cover. The real text colour can't
// do that: dark ink on a dark page is what needs catching.
const MARKER = [255, 0, 255];
const MARK_TEXT = `[data-a11y-mark] { -webkit-text-fill-color: rgb(${MARKER}) !important; }`;

// The elements whose own text is behind an axe target and not yet measured. A
// highlighted word brings the rest of its heading, which can land on the band.
function textElements(selector) {
  const matches = document.querySelectorAll(selector);
  if (matches.length !== 1) throw new Error(`${selector} matches ${matches.length} elements`);
  const [target] = matches;
  const root = target.closest("em")?.closest("h1, h2, h3") || target;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  window.__measured ??= new Set();
  window.__found = [];
  const runs = [];
  let text = 0;
  let measured = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim()) continue;
    text += 1;
    const element = node.parentElement;
    if (window.__measured.has(element)) {
      measured += 1;
      continue;
    }
    const box = element.getBoundingClientRect();
    const shown = element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    // 1px is the screen-reader-only clip.
    if (!shown || box.width <= 1 || box.height <= 1) continue;
    window.__measured.add(element);
    window.__found.push(element);
    let opacity = 1;
    for (let at = element; at; at = at.parentElement)
      opacity *= Number(getComputedStyle(at).opacity);
    const { color, fontSize, fontWeight } = getComputedStyle(element);
    const size = Number.parseFloat(fontSize);
    runs.push({
      text: node.textContent.trim().slice(0, 40),
      beside: !target.contains(element),
      color,
      opacity,
      large: size >= 24 || (size >= 18.66 && Number(fontWeight) >= 700),
    });
  }
  const skipped = runs.length > 0 || measured > 0 ? null : text > 0 ? "not visible" : "no text";
  return { runs, skipped };
}

// Marks one found element and returns the part of the screen its glyphs are in.
function markText(index) {
  const element = window.__found[index];
  element.scrollIntoView({ block: "center" });
  element.dataset.a11yMark = "";
  const rects = [...element.childNodes]
    .filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim())
    .flatMap((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()];
    });
  // Italics and descenders can reach past the text's own box.
  const margin = Number.parseFloat(getComputedStyle(element).fontSize) / 2;
  const x = Math.max(0, Math.floor(Math.min(...rects.map((r) => r.left)) - margin));
  const y = Math.max(0, Math.floor(Math.min(...rects.map((r) => r.top)) - margin));
  const right = Math.min(innerWidth, Math.ceil(Math.max(...rects.map((r) => r.right)) + margin));
  const bottom = Math.min(innerHeight, Math.ceil(Math.max(...rects.map((r) => r.bottom)) + margin));
  return { x, y, width: right - x, height: bottom - y };
}

// The distinct background colours under the glyphs: the pixels the marked text
// covers by half or more.
async function glyphBackgrounds({ marked, hidden, marker }) {
  const pixels = async (png) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height).data;
  };
  const [over, under] = [await pixels(marked), await pixels(hidden)];
  const colors = new Set();
  let glyphs = 0;
  // Just past the rightmost glyph pixel, from the screenshot's left edge.
  let right = 0;
  const image = new DataView(Uint8Array.from(atob(marked), (c) => c.charCodeAt(0)).buffer);
  for (let at = 0; at < under.length; at += 4) {
    let moved = 0;
    let full = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const span = marker[channel] - under[at + channel];
      moved += (over[at + channel] - under[at + channel]) * span;
      full += span * span;
    }
    if (full < 10_000) throw new Error("a background is too close to the marker colour");
    if (moved / full < 0.5) continue;
    glyphs += 1;
    // A PNG keeps its width in bytes 16 to 19.
    right = Math.max(right, ((at / 4) % image.getUint32(16)) + 1);
    colors.add((under[at] << 16) | (under[at + 1] << 8) | under[at + 2]);
  }
  return {
    glyphs,
    right,
    colors: [...colors].map((value) => [value >> 16, (value >> 8) & 255, value & 255]),
  };
}

// The lowest contrast between a run's text colour and any pixel behind it.
function worstContrast({ color, opacity }, backgrounds) {
  assert.match(color, /^rgba?\(/, "a text colour this test can read");
  const [r, g, b, a = 1] = color.match(/[\d.]+/g).map(Number);
  const alpha = a * opacity;
  let worst = { ratio: Number.POSITIVE_INFINITY };
  for (const background of backgrounds) {
    const text = [r, g, b].map((channel, i) =>
      Math.round(channel * alpha + background[i] * (1 - alpha)),
    );
    const [dark, light] = [luminance(text), luminance(background)].sort((x, y) => x - y);
    const ratio = (light + 0.05) / (dark + 0.05);
    if (ratio < worst.ratio) worst = { ratio, text, background };
  }
  return worst;
}

for (const [colorScheme, width] of [
  ["light", 1280],
  ["dark", 375],
]) {
  test(`text axe can't judge has enough contrast (${colorScheme}, ${width}px)`, {
    timeout: 120_000,
  }, async (t) => {
    const axe = readFileSync(
      new URL("../node_modules/axe-core/axe.min.js", import.meta.url),
      "utf8",
    );
    const page = await auditPage(t, colorScheme, width);
    const failures = [];
    const skipped = {};
    const counts = [];
    let lowest = [];
    for (const path of PAGE_PATHS) {
      await page.goto(`${baseUrl}${path}`);
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      await page.evaluate(axe);
      const targets = await page.evaluate(async () => {
        const { incomplete } = await globalThis.axe.run(document, {
          runOnly: ["color-contrast"],
        });
        return incomplete.flatMap(({ nodes }) => nodes.map(({ target }) => target.join(" ")));
      });
      await page.addStyleTag({ content: HIDE_TEXT + MARK_TEXT });
      let checked = 0;
      for (const selector of targets) {
        const found = await page.evaluate(textElements, selector);
        if (found.skipped) skipped[found.skipped] = (skipped[found.skipped] ?? 0) + 1;
        for (const [i, run] of found.runs.entries()) {
          const clip = await page.evaluate(markText, i);
          const marked = await page.screenshot({ clip, scale: "css" });
          await page.evaluate((index) => delete window.__found[index].dataset.a11yMark, i);
          const hidden = await page.screenshot({ clip, scale: "css" });
          const { glyphs, colors } = await page.evaluate(glyphBackgrounds, {
            marked: marked.toString("base64"),
            hidden: hidden.toString("base64"),
            marker: MARKER,
          });
          checked += 1;
          const label = run.beside ? `the heading around ${selector}` : selector;
          const where = `${path} ${label} "${run.text}"`;
          if (glyphs === 0) {
            failures.push(`no glyph pixels found: ${where}`);
            continue;
          }
          const { ratio, text, background } = worstContrast(run, colors);
          const required = run.large ? 3 : 4.5;
          const line = `${ratio.toFixed(2)}:1 (needs ${required}) ${where}, rgb(${text}) on rgb(${background})`;
          lowest.push({ margin: ratio / required, line });
          if (ratio < required) failures.push(line);
        }
      }
      counts.push(`${path} ${checked}`);
      lowest = lowest.sort((a, b) => a.margin - b.margin).slice(0, 5);
    }
    t.diagnostic(`text elements checked: ${counts.join(", ")}`);
    t.diagnostic(`axe targets skipped: ${JSON.stringify(skipped)}`);
    for (const { line } of lowest) t.diagnostic(`closest to the limit: ${line}`);
    assert.ok(lowest.length > 0, "no text was measured");
    assert.deepEqual(failures, []);
  });
}

// In the dark theme the highlighted words are dark ink, so whatever reaches past
// the highlight is lost against the page.
test("the heading highlight reaches past its last glyph", { timeout: 30_000 }, async (t) => {
  for (const width of [375, 1280]) {
    const page = await auditPage(t, "dark", width, { deviceScaleFactor: 4 });
    await page.goto(`${baseUrl}/projects/portwing`);
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    await page.addStyleTag({ content: HIDE_TEXT + MARK_TEXT });
    await page.locator("h1 em > span").evaluate((element) => {
      window.__found = [element];
    });
    const clip = await page.evaluate(markText, 0);
    const marked = await page.screenshot({ clip });
    const edge = await page.locator("h1 em").evaluate((element) => {
      delete element.firstElementChild.dataset.a11yMark;
      return element.getBoundingClientRect().right;
    });
    const hidden = await page.screenshot({ clip });
    const { glyphs, right } = await page.evaluate(glyphBackgrounds, {
      marked: marked.toString("base64"),
      hidden: hidden.toString("base64"),
      marker: MARKER,
    });
    assert.ok(glyphs > 0, `${width}px: no glyph pixels found`);
    const overhang = clip.x + right / 4 - edge;
    assert.ok(overhang <= 0, `${width}px: the heading sticks out ${overhang.toFixed(2)}px`);
  }
});

// The wordmark is huge and its highlight is taller than its line, so it can cover what follows.
test("the footer wordmark's highlight stays clear of the privacy text", {
  timeout: 60_000,
}, async (t) => {
  for (const colorScheme of ["light", "dark"]) {
    for (const width of [390, 768, 1024, 1360]) {
      const page = await auditPage(t, colorScheme, width);
      await page.goto(baseUrl);
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      const { lines, covered } = await page.locator("footer").evaluate((footer) => {
        const em = footer.querySelector('p[aria-hidden="true"] em');
        const range = document.createRange();
        range.selectNodeContents(em.parentElement.nextElementSibling);
        const box = em.getBoundingClientRect();
        const rects = [...range.getClientRects()];
        return {
          lines: rects.length,
          covered: rects
            .filter((r) => r.left < box.right && r.right > box.left)
            .map((r) => Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top))
            .filter((depth) => depth > 0),
        };
      });
      assert.ok(lines > 0, `${colorScheme} ${width}px: no privacy text found`);
      assert.deepEqual(covered, [], `${colorScheme} ${width}px: the highlight covers the text`);
    }
  }
});

// A second line's highlight must not paint over the highlighted descenders of the line above.
test("a wrapped heading highlight doesn't paint over the line above", {
  timeout: 60_000,
}, async (t) => {
  const isMarker = (data, at) => data[at] > 240 && data[at + 1] < 15 && data[at + 2] > 240;
  for (const width of [390, 1280]) {
    const page = await auditPage(t, "dark", width, { deviceScaleFactor: 2 });
    for (const slug of ["portkey-admin-mcp", "systema-machinae"]) {
      const where = `${slug} ${width}px`;
      await page.goto(`${baseUrl}/projects/${slug}`);
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      await page.addStyleTag({
        // Whether these names wrap at a given width depends on the platform's fonts, so force it.
        content: `h1 { width: min-content !important; } h1, h1 * { -webkit-text-fill-color: rgb(${MARKER}) !important; }`,
      });
      const { lines, clip } = await page.locator("h1").evaluate((h1) => {
        h1.scrollIntoView({ block: "center" });
        const box = h1.getBoundingClientRect();
        const margin = Number.parseFloat(getComputedStyle(h1).fontSize) / 2;
        const x = Math.max(0, Math.floor(box.left - margin));
        const y = Math.max(0, Math.floor(box.top - margin));
        return {
          lines: h1.querySelector("em").getClientRects().length,
          clip: {
            x,
            y,
            width: Math.min(innerWidth, Math.ceil(box.right + margin)) - x,
            height: Math.min(innerHeight, Math.ceil(box.bottom + margin)) - y,
          },
        };
      });
      assert.ok(lines > 1, `${where}: the heading did not wrap`);
      const pixels = async () =>
        sharp(await page.screenshot({ clip }))
          .ensureAlpha()
          .raw()
          .toBuffer();
      const highlighted = await pixels();
      await page.addStyleTag({ content: "h1 em { background: transparent !important; }" });
      const bare = await pixels();
      let glyphs = 0;
      let lost = 0;
      for (let at = 0; at < bare.length; at += 4) {
        if (!isMarker(bare, at)) continue;
        glyphs += 1;
        if (!isMarker(highlighted, at)) lost += 1;
      }
      assert.ok(glyphs > 0, `${where}: no glyph pixels found`);
      assert.equal(lost, 0, `${where}: the highlight covers ${lost} of ${glyphs} glyph pixels`);
    }
  }
});

test("plate footers keep their links on the right, even when the licence wraps", {
  timeout: 60_000,
}, async (t) => {
  for (const width of [320, 390, 768, 1024, 1360]) {
    const page = await auditPage(t, "light", width);
    await page.goto(baseUrl);
    await page.evaluate(() => document.fonts.ready.then(() => {}));
    const feet = await page.locator("#specimens article").evaluateAll((plates) =>
      plates.map((plate) => {
        const foot = plate.lastElementChild.lastElementChild;
        const range = document.createRange();
        range.selectNodeContents(foot.firstElementChild);
        const links = [...foot.querySelectorAll("a")];
        return {
          name: plate.querySelector("h3").textContent,
          right: foot.getBoundingClientRect().right - links.at(-1).getBoundingClientRect().right,
          above: range.getBoundingClientRect().top - foot.getBoundingClientRect().top,
        };
      }),
    );
    assert.ok(feet.length > 0, "no plates found");
    for (const { name, right, above } of feet) {
      // 6px is the footer's own right padding.
      assert.ok(Math.abs(right - 6) <= 1, `${name} ${width}px: links ${right}px from the right`);
      assert.ok(above >= 10, `${name} ${width}px: ${above}px between the rule and the licence`);
    }
  }
});

test("Drydock's homepage thumbnail fills its frame and Mouthtype's is left alone", {
  timeout: 30_000,
}, async (t) => {
  const page = await auditPage(t, "light", 1360);
  await page.goto(baseUrl);
  // The panel behind a thumbnail is close to Drydock's own grey, so paint it to show any band.
  await page.addStyleTag({
    content: `article img[src^="/shots/"] { background: rgb(${MARKER}) !important; }`,
  });
  const drydock = page.locator(`article img[src="${shotPath("drydock", 800)}"]`);
  await drydock.scrollIntoViewIfNeeded();
  // WebKit rejects decode() while a lazy image is still starting its load.
  await page.waitForFunction(
    (img) => img.complete && img.naturalWidth,
    await drydock.elementHandle(),
  );
  const { data, info } = await sharp(await drydock.screenshot())
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  // The outer 3px are the border and, in Firefox, a sub-pixel seam under it. A band is far taller.
  const edge = 3;
  let bare = 0;
  for (let y = edge; y < info.height - edge; y += 1) {
    for (let x = edge; x < info.width - edge; x += 1) {
      const at = (y * info.width + x) * 4;
      if (data[at] > 240 && data[at + 1] < 15 && data[at + 2] > 240) bare += 1;
    }
  }
  assert.equal(bare, 0, `${bare} pixels of the frame show around Drydock's picture`);
  const fit = (img) => [getComputedStyle(img).objectFit, getComputedStyle(img).objectPosition];
  assert.deepEqual(await drydock.evaluate(fit), ["cover", "90% 0%"]);
  const mouthtype = page.locator(`article img[src="${shotPath("mouthtype", 800)}"]`);
  assert.deepEqual(await mouthtype.evaluate(fit), ["contain", "50% 50%"]);
});

const FULL_SIZE = "Open full size (opens in a new tab)";

// The captures can't be read at phone width, so each one opens the full-size file.
test("on a phone each project screenshot links to its full-size file", {
  timeout: 90_000,
}, async (t) => {
  const page = await auditPage(t, "light", 390);
  await turnstilePage(t, "withhold", page);
  const key = await linkTabKey(page);
  assert.ok(key, `${engineName}: neither Tab nor Alt+Tab moves focus to a link`);
  let linked = 0;
  for (const slug of PROJECT_SLUGS) {
    const shot = SCREENSHOTS[slug];
    await page.goto(`${baseUrl}/projects/${slug}`);
    const link = page.getByRole("link", { name: FULL_SIZE, exact: true });
    if (!shot || shot.wideOnly) {
      assert.equal(await page.locator("main a", { hasText: "Open full size" }).count(), 0, slug);
      continue;
    }
    linked += 1;
    assert.equal(await link.count(), 1, slug);
    assert.ok((await link.boundingBox()).height >= 44, `${slug}: too short to tap`);
    assert.equal(await link.getAttribute("target"), "_blank", slug);
    assert.equal(await link.getAttribute("rel"), "noopener noreferrer", slug);
    const href = await link.getAttribute("href");
    if (!shot.original) assert.equal(href, shotPath(slug, 1600), slug);
    const file = await fetch(new URL(href, baseUrl), { signal: AbortSignal.timeout(5000) });
    assert.equal(file.status, 200, `${slug}: ${href}`);
    assert.match(file.headers.get("content-type"), /^image\//, `${slug}: ${href}`);
    const tapped = await page.getByRole("img", { name: shot.alt, exact: true }).evaluate((img) => {
      img.scrollIntoView({ block: "center" });
      const r = img.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit.closest("a")?.getAttribute("href");
    });
    assert.equal(tapped, href, `${slug}: tapping the picture misses the link`);

    // Reached by keyboard, the ring goes round the words under the picture.
    await page.locator("button:enabled", { hasText: "Notify me" }).waitFor();
    const focused = () => link.evaluate((a) => a === document.activeElement);
    for (let press = 0; press < 40 && !(await focused()); press += 1) {
      await page.keyboard.press(key);
    }
    assert.ok(await focused(), `${slug}: the keyboard never reached the link`);
    const ring = await link.evaluate((a) => {
      const style = getComputedStyle(a);
      const reach = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth);
      const r = a.getBoundingClientRect();
      const picture = a.parentElement.querySelector("img").getBoundingClientRect();
      return {
        style: style.outlineStyle,
        width: Number.parseFloat(style.outlineWidth),
        inside: r.left - reach >= 0 && r.right + reach <= innerWidth,
        clear: r.top - reach >= picture.bottom,
      };
    });
    assert.deepEqual(ring, { style: "solid", width: 2, inside: true, clear: true }, slug);
  }
  assert.equal(linked, 5);
});

test("a wide screen has no full-size link to see or tab to", {
  timeout: 30_000,
}, async (t) => {
  const page = await auditPage(t, "light", 1280);
  await page.goto(`${baseUrl}/projects/careerrat`);
  const link = page.locator("main a", { hasText: "Open full size" });
  assert.equal(await link.count(), 1);
  assert.equal(await link.isVisible(), false);
  assert.equal(
    await link.evaluate((a) => {
      a.focus();
      return a === document.activeElement;
    }),
    false,
  );
});

test("a retired project's notice is a bordered label in the main text colour", {
  timeout: 60_000,
}, async (t) => {
  for (const colorScheme of ["light", "dark"]) {
    const page = await auditPage(t, colorScheme, 390);
    for (const slug of PROJECT_SLUGS) {
      await page.goto(`${baseUrl}/projects/${slug}`);
      const label = page.locator("main").getByText("No longer updated", { exact: true });
      assert.equal(await label.count(), slug === "careerrat" ? 1 : 0, `${colorScheme} ${slug}`);
      if (slug !== "careerrat") continue;
      const look = await label.evaluate((p) => {
        const style = getComputedStyle(p);
        let under = p;
        while (getComputedStyle(under).backgroundColor === "rgba(0, 0, 0, 0)") {
          under = under.parentElement;
        }
        return {
          color: style.color,
          main: getComputedStyle(p.closest("main")).color,
          border: [style.borderTopStyle, style.borderTopWidth],
          borderColor: style.borderTopColor,
          paper: getComputedStyle(under).backgroundColor,
        };
      });
      assert.equal(look.color, look.main, `${colorScheme}: not the main text colour`);
      assert.deepEqual(look.border, ["solid", "1px"], colorScheme);
      const paper = look.paper
        .match(/[\d.]+/g)
        .slice(0, 3)
        .map(Number);
      // 4.5:1 for the words, and WCAG 1.4.11's 3:1 for the line round them.
      for (const [color, needs] of [
        [look.color, 4.5],
        [look.borderColor, 3],
      ]) {
        const { ratio } = worstContrast({ color, opacity: 1 }, [paper]);
        assert.ok(ratio >= needs, `${colorScheme}: ${ratio.toFixed(2)}:1, needs ${needs}`);
      }
    }
  }
});

// WebKit on macOS only Tabs to links with Alt held. Ask a bare page which key
// reaches a link here, so a fault in the site can't change the answer.
async function linkTabKey(page) {
  for (const key of ["Tab", "Alt+Tab"]) {
    await page.setContent('<a href="#a">a link</a>');
    await page.keyboard.press(key);
    if (await page.evaluate(() => document.activeElement.tagName === "A")) return key;
  }
  return null;
}

// Before the first Tab: list the controls a keyboard has to reach and note how
// everything looks at rest, to compare with how it looks when focused.
function startWalk() {
  const look = (element) => {
    const style = getComputedStyle(element);
    return {
      outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
      painted:
        style.outlineStyle !== "none" &&
        Number.parseFloat(style.outlineWidth) > 0 &&
        !/, 0\)$|^transparent$/.test(style.outlineColor),
      rest: [
        style.boxShadow,
        style.borderColor,
        style.borderStyle,
        style.borderWidth,
        style.backgroundColor,
        style.color,
        style.textDecorationLine,
      ].join(),
    };
  };
  const name = (element) => {
    const label = element.textContent.trim() || element.getAttribute("aria-label") || element.name;
    return `${element.localName} "${String(label).slice(0, 40)}" ${element.getAttribute("href") ?? ""}`.trim();
  };
  const hidden = (element) =>
    !element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
    element.closest('[aria-hidden="true"], [inert]') !== null;
  // Some of what's drawn is on screen, the WCAG 2.4.11 line. Engines don't promise
  // more: Firefox leaves a partly visible link where it is. Going by the drawn
  // fragments skips the empty ones around a link that wraps a block.
  const onScreen = (element) =>
    [...element.getClientRects()].some(
      (r) =>
        r.width > 0 &&
        r.height > 0 &&
        r.right > 0 &&
        r.left < innerWidth &&
        r.bottom > 0 &&
        r.top < innerHeight,
    );
  const controls = [
    ...document.querySelectorAll(
      'a[href], button, input, summary, select, textarea, [tabindex]:not(iframe), [contenteditable]:not([contenteditable="false"])',
    ),
  ].filter(
    (element) =>
      !element.disabled &&
      element.type !== "hidden" &&
      !(element.getAttribute("tabindex") < 0) &&
      !hidden(element),
  );
  const atRest = new Map([...document.querySelectorAll("*")].map((el) => [el, look(el)]));
  const walk = { look, name, hidden, onScreen, controls, atRest, stops: [] };
  window.__walk = walk;
  // Note whether a script had a hand in the latest Tab press.
  addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Tab") Object.assign(walk, { press: event, held: true, called: false });
    },
    true,
  );
  addEventListener(
    "keyup",
    () => {
      walk.held = false;
    },
    true,
  );
  const { focus } = HTMLElement.prototype;
  HTMLElement.prototype.focus = function (...args) {
    if (walk.held) walk.called = true;
    return focus.apply(this, args);
  };
  return controls.length;
}

// What has focus now, or null once focus has left the page.
function readStop() {
  const { look, name, hidden, controls, atRest, stops, press, called } = window.__walk;
  const element = document.activeElement;
  if (!element || element === document.body || element === document.documentElement) return null;
  const previous = stops.at(-1);
  const seen = stops.indexOf(element);
  stops.push(element);
  const box = element.getBoundingClientRect();
  const now = look(element);
  const before = atRest.get(element);
  // The ring and what it's drawn on, as opaque colours: an inset ring sits on the
  // element, any other on what's behind it.
  const ringColors = () => {
    const style = getComputedStyle(element);
    const layers = [];
    const inset = Number.parseFloat(style.outlineOffset) < 0;
    for (let at = inset ? element : element.parentElement; at; at = at.parentElement)
      layers.unshift(getComputedStyle(at).backgroundColor);
    const context = document.createElement("canvas").getContext("2d");
    const paint = (color) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    let surface = paint("#fff");
    for (const layer of layers) surface = paint(layer);
    return { surface, color: paint(style.outlineColor) };
  };
  return {
    name: name(element),
    seen,
    control: controls.indexOf(element),
    backwards:
      previous !== undefined &&
      !(previous.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING),
    // 1px is the screen-reader-only clip, which hides a field like the honeypot.
    hidden: hidden(element) || box.width <= 1 || box.height <= 1,
    honeypot: element.matches('input[name="website"]'),
    skipLink: element.matches('a[href="#main"]'),
    ring: now.painted && now.outline !== before?.outline ? ringColors() : null,
    restyled: now.rest !== before?.rest,
    scripted: Boolean(press?.defaultPrevented || called),
  };
}

async function openForKeyboard(page, path) {
  await page.goto(`${baseUrl}${path}`);
  // Enabled once React has hydrated the form.
  await page.locator("button:enabled", { hasText: "Notify me" }).waitFor();
}

// WCAG 1.4.11 asks 3:1 of a focus ring against what's next to it.
function ringShows({ color, surface }) {
  return worstContrast({ color: `rgb(${color})`, opacity: 1 }, [surface]).ratio >= 3;
}

// Tabs through one page and returns everything that's wrong with the trip.
// `fault` breaks the page before the walk, to show the walk notices.
async function walkPage(page, path, key, fault) {
  const problems = [];
  await openForKeyboard(page, path);
  await fault?.(page);
  assert.equal(await page.locator('input[name="website"]').count(), 1, `${path}: the honeypot`);
  const controls = await page.evaluate(startWalk);
  const stops = [];
  const cap = controls + 10;
  let stayed = false;
  for (let press = 0; press < cap; press += 1) {
    await page.keyboard.press(key);
    const stop = await page.evaluate(readStop);
    // The browser wraps to the top by itself; a script doing it traps the keyboard.
    if (stop?.seen === 0 && stop.scripted) {
      problems.push(`a script sent focus from ${stops.at(-1).name} back to ${stop.name}`);
    }
    if (stop === null || stop.seen === 0) break;
    // Firefox sometimes spends one Tab after the last control on its own toolbar,
    // and the page still reports that control as focused.
    if (!stayed && stop.control === controls - 1 && stop.seen === stops.length - 1) {
      stayed = true;
      continue;
    }
    if (stop.seen > 0) {
      problems.push(`focus came back to ${stop.name} before the end of the page`);
      break;
    }
    // WebKit scrolls to a text field a moment after focusing it.
    const scrolled = await page
      .waitForFunction(() => window.__walk.onScreen(document.activeElement), undefined, {
        timeout: 1_000,
      })
      .then(
        () => true,
        () => false,
      );
    if (!scrolled) problems.push(`focused outside the viewport: ${stop.name}`);
    stops.push(stop);
    if (press === cap - 1) problems.push(`focus was still on the page after ${cap} presses`);
  }

  const missed = await page.evaluate(
    (reached) =>
      window.__walk.controls
        .filter((_, i) => !reached.includes(i))
        .map((element) => window.__walk.name(element)),
    stops.map((stop) => stop.control),
  );
  problems.push(...missed.map((name) => `never reached: ${name}`));
  for (const stop of stops) {
    if (stop.honeypot) problems.push("the honeypot was focused");
    if (stop.hidden) problems.push(`hidden element focused: ${stop.name}`);
    if (stop.backwards) problems.push(`out of DOM order: ${stop.name}`);
    if (!stop.restyled && !(stop.ring && ringShows(stop.ring))) {
      problems.push(`no visible focus indicator: ${stop.name}`);
    }
  }

  // From the last stop, Shift+Tab goes back to the one before it.
  if (stops.length > 1) {
    await page.evaluate((last) => window.__walk.stops[last].focus(), stops.length - 1);
    await page.keyboard.press(`Shift+${key}`);
    const stop = await page.evaluate(readStop);
    const previous = stops.length - 2;
    if (stop?.seen !== previous) {
      problems.push(`Shift+Tab went to ${stop?.name ?? "nothing"}, not ${stops[previous].name}`);
    }
  }

  if (!stops[0]?.skipLink) {
    problems.push(`the first stop is ${stops[0]?.name ?? "nothing"}, not the skip link`);
  } else {
    await openForKeyboard(page, path);
    await page.keyboard.press(key);
    await page.keyboard.press("Enter");
    const inMain = () =>
      page.evaluate(() => document.querySelector("main#main")?.contains(document.activeElement));
    if (!(await inMain())) await page.keyboard.press(key);
    if (!(await inMain())) problems.push("the skip link doesn't lead into main");
  }
  return { stops: stops.length, controls, problems: problems.map((line) => `${path}: ${line}`) };
}

for (const [colorScheme, width] of [
  ["light", 1280],
  ["dark", 375],
]) {
  test(`the keyboard reaches every control in order (${colorScheme}, ${width}px)`, {
    timeout: 120_000,
  }, async (t) => {
    const page = await auditPage(t, colorScheme, width);
    // Focusing the email field loads Turnstile, so it gets the local stand-in.
    await turnstilePage(t, "withhold", page);
    const key = await linkTabKey(page);
    assert.ok(key, `${engineName}: neither Tab nor Alt+Tab moves focus to a link`);
    const problems = [];
    const counts = [];
    for (const path of PAGE_PATHS) {
      const walk = await walkPage(page, path, key);
      counts.push(`${path} ${walk.stops}/${walk.controls}`);
      problems.push(...walk.problems);
    }
    t.diagnostic(`${key}, stops/controls: ${counts.join(", ")}`);
    assert.deepEqual(problems, []);
  });
}

// Each fault goes into a real page that walks clean without it.
test("the keyboard walk catches the faults it's there for", { timeout: 60_000 }, async (t) => {
  const page = await auditPage(t, "light", 1280);
  await turnstilePage(t, "withhold", page);
  const key = await linkTabKey(page);
  assert.ok(key, `${engineName}: neither Tab nor Alt+Tab moves focus to a link`);
  const path = "/no-such-page";
  const problems = async (fault) => (await walkPage(page, path, key, fault)).problems;
  assert.deepEqual(await problems(), []);

  // A script steps over a select on the way down.
  const skipped = await problems(() =>
    page.evaluate(() => {
      const link = document.querySelector("main a[href]");
      const select = document.createElement("select");
      select.tabIndex = 0;
      select.append(new Option("Unreachable"));
      link.after(select);
      link.addEventListener("keydown", (event) => {
        if (event.key !== "Tab" || event.shiftKey) return;
        event.preventDefault();
        const after = [...document.querySelectorAll("a[href], button, input, select")];
        after[after.indexOf(select) + 1].focus();
      });
    }),
  );
  assert.deepEqual(skipped, [`${path}: never reached: select "Unreachable"`]);

  const faint = await problems(() =>
    page.addStyleTag({ content: ":focus-visible { outline-color: var(--paper) !important; }" }),
  );
  assert.ok(faint.length > 0, "a ring the colour of the paper went unnoticed");
  for (const line of faint) assert.match(line, /: no visible focus indicator: /);

  const wrapped = await problems(() =>
    page.evaluate(() => {
      const controls = [...document.querySelectorAll("a[href], button, input")];
      const last = controls.at(-1);
      last.addEventListener("keydown", (event) => {
        if (event.key !== "Tab" || event.shiftKey) return;
        event.preventDefault();
        controls[0].focus();
      });
    }),
  );
  assert.equal(wrapped.length, 1, wrapped.join("\n"));
  assert.match(wrapped[0], /: a script sent focus from .+ back to a "Skip to content/);
});

test("a retired project says it's no longer updated and doesn't ask for support", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  await page.goto(`${baseUrl}/`);
  const plate = (name) =>
    page.locator("article").filter({ has: page.getByRole("heading", { name }) });
  assert.equal(await plate("CareerRat").getByText("No longer updated").count(), 1);
  assert.equal(await plate("Drydock").getByText("No longer updated").count(), 0);
  for (const [slug, count] of [
    ["careerrat", 1],
    ["drydock", 0],
  ]) {
    await page.goto(`${baseUrl}/projects/${slug}`);
    const main = page.locator("main");
    assert.equal(await main.getByText("No longer updated", { exact: true }).count(), count, slug);
    assert.equal(await main.getByText("Funded from the shared pool.").count(), 1 - count, slug);
  }
});

test("support renders GitHub Sponsors first and the six tiers with validated links", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${baseUrl}/support`, { waitUntil: "networkidle" });
  const sponsors = page.getByRole("link", { name: /Sponsor CodesWhat on GitHub/ });
  assert.equal(await sponsors.getAttribute("href"), "https://github.com/sponsors/CodesWhat");
  assert.equal(await page.locator("#tiers ul > li").count(), 6);
  const hrefs = await page
    .locator("#tiers ul a[href^='https://buy.stripe.com/']")
    .evaluateAll((links) => links.map((link) => link.href));
  assert.deepEqual(hrefs.sort(), [
    "https://buy.stripe.com/test_monthly5",
    "https://buy.stripe.com/test_once50",
  ]);
  // the insecure link is dropped and unset tiers say so
  assert.equal(await page.getByText("Opening soon", { exact: true }).count(), 4);
  assert.equal(await page.locator("a[href^='http://']").count(), 0);
  assert.deepEqual(errors, []);
});

test("support page publishes no costs and links Systema's own page", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  await page.goto(`${baseUrl}/support`, { waitUntil: "networkidle" });
  assert.equal(await page.locator("#where-the-money-goes").count(), 0);
  assert.equal(await page.locator("#tiers").count(), 1);
  // innerText is visible text only; textContent would include script payloads.
  const body = await page.locator("body").innerText();
  for (const text of [
    "PLACEHOLDER",
    "Running cost",
    "$99/year",
    "$30/month",
    "costs to run",
    "What it costs",
  ]) {
    assert.equal(body.includes(text), false, text);
  }
  const systema = page.getByRole("link", { name: /its own page/ });
  assert.equal(await systema.count(), 1);
  assert.equal(await systema.getAttribute("href"), "https://systemamachinae.com/support");
  assert.equal(
    await page
      .locator('section[aria-labelledby="sup-title"]')
      .getByRole("link", { name: /its own page/ })
      .count(),
    1,
  );
});

test("the footer signup rejects an invalid address without calling the API", {
  timeout: 15_000,
}, async (t) => {
  const page = await localPage(t);
  const calls = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/subscribe")) calls.push(request.url());
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const field = page.getByLabel(/A note when something new ships/);
  assert.equal(await field.inputValue(), "", "the field starts empty");
  for (const address of ["a@b", "two words@example.com", "reader@example.com extra"]) {
    // Start each address on a fresh page so the alert can't be left over from the last one.
    await page.reload({ waitUntil: "networkidle" });
    await field.fill(address);
    await page.getByRole("button", { name: "Notify me" }).click();
    await page
      .getByRole("alert")
      .filter({ hasText: "valid email address" })
      .waitFor({ timeout: 5_000 });
  }
  assert.deepEqual(calls, []);
});

test("an address typed before hydration is still submitted", {
  timeout: 30_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "pass");
  const bodies = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/subscribe")) bodies.push(request.postDataJSON());
  });
  // Pin one address for this test's own signup requests.
  await page.route("**/api/subscribe", (route) =>
    route.continue({ headers: { ...route.request().headers(), "x-forwarded-for": "192.0.2.250" } }),
  );
  // Hold every script chunk so the server HTML stays unhydrated while we type.
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/_next/static/**/*.js", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  const field = page.getByLabel(/A note when something new ships/);
  await field.fill("early@example.com");
  assert.equal(await field.inputValue(), "early@example.com");

  // Before hydration there is no handler, so the submit must be inert: a native
  // submit would GET /?email=... and leak the address into the URL and history.
  const submit = page.getByRole("button", { name: "Notify me" });
  assert.equal(await submit.isDisabled(), true, "Submit is disabled until hydration");
  const urlBefore = page.url();
  await field.press("Enter");
  await page.waitForTimeout(500);
  assert.equal(page.url(), urlBefore, "Enter before hydration does not navigate");
  assert.doesNotMatch(page.url(), /email=/);
  assert.deepEqual(bodies, [], "no /api/subscribe request before hydration");

  release();
  const handle = await field.elementHandle();
  await page.waitForFunction(
    (el) => Object.keys(el).some((key) => key.startsWith("__reactProps$")),
    handle,
    { timeout: 15_000 },
  );
  await submit.click();
  await page
    .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
    .waitFor({ timeout: 5_000 });
  assert.deepEqual(bodies, [
    { email: "early@example.com", turnstileResponse: TURNSTILE_DUMMY_RESPONSE },
  ]);
});

test("the page doesn't jump when the web fonts replace the fallback fonts", {
  timeout: 40_000,
}, async (t) => {
  // Firefox paints plain Times before it can use another @font-face, and WebKit on Linux can't
  // find the italic stand-in by name, so only the nav is checked there.
  const serifHolds =
    engineName === "chromium" || (engineName === "webkit" && process.platform === "darwin");
  const cases = [
    { path: "/", width: 390 },
    { path: "/support", width: 390 },
    { path: "/support", width: 375 },
    { path: "/support", width: 768 },
    ...(serifHolds
      ? [
          { path: "/", width: 360 },
          { path: "/", width: 1280 },
          { path: "/support", width: 1536 },
        ]
      : []),
  ];
  for (const { path, width } of cases) {
    const page = await localPage(t);
    await page.setViewportSize({ width, height: 844 });
    const held = [];
    let release = false;
    await page.route("**/*.woff2", (route) => {
      if (release) return route.continue();
      held.push(route);
    });
    await page.goto(baseUrl + path, { waitUntil: "domcontentloaded" });
    const measure = () =>
      page.evaluate(() => ({
        main: document.querySelector("main").getBoundingClientRect().top,
        heading: document.querySelector("h1").getBoundingClientRect().height,
      }));
    await page.getByRole("heading", { level: 1 }).waitFor();
    const before = await measure();
    assert.ok(held.length > 0, "the fonts were held back");
    release = true;
    await Promise.all(held.map((route) => route.continue()));
    // fonts.ready and fonts.check() don't fail when a font errors, so look for the loaded
    // faces themselves. Otherwise this would compare the fallback layout with itself.
    await page.waitForFunction(
      () => {
        const loaded = [...document.fonts]
          .filter((face) => face.status === "loaded")
          .map((face) => `${face.family.replaceAll('"', "")} ${face.style}`);
        return [
          "Instrument Serif normal",
          "Instrument Serif italic",
          "JetBrains Mono normal",
        ].every((face) => loaded.includes(face));
      },
      null,
      { timeout: 5_000 },
    );
    const after = await measure();
    for (const part of serifHolds ? ["main", "heading"] : ["main"]) {
      assert.ok(
        Math.abs(after[part] - before[part]) < 4,
        `${path} at ${width}px: ${part} went from ${before[part]} to ${after[part]}`,
      );
    }
  }
});

test("the header doesn't overlap when a visitor spaces out the text", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  await page.goto(`${baseUrl}/support`);
  await page.evaluate(() => document.fonts.ready);
  // The spacing WCAG 1.4.12 says a page has to survive.
  await page.addStyleTag({
    content: "* { letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }",
  });
  for (const width of [320, 360, 375, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 844 });
    const overlaps = await page.evaluate(() => {
      const text = (element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect();
      };
      const header = document.querySelector("header");
      const logo = text(header.querySelector("a[href='/']"));
      return [...header.querySelectorAll("nav a, button")]
        .filter((element) => {
          const box = element.matches("button") ? element.getBoundingClientRect() : text(element);
          return (
            box.left < logo.right &&
            box.right > logo.left &&
            box.top < logo.bottom &&
            box.bottom > logo.top
          );
        })
        .map((element) => element.textContent);
    });
    assert.deepEqual(overlaps, [], `at ${width}px`);
  }
});

test("with JavaScript off, submitting the signup never puts the address in the URL", {
  timeout: 20_000,
}, async (t) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  t.after(() => context.close());
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === baseUrl) return route.continue();
    return route.abort();
  });
  const page = await context.newPage();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  const field = page.getByLabel(/A note when something new ships/);
  await field.fill("nojs@example.com");
  await field.press("Enter");
  await page.getByRole("button", { name: "Notify me" }).click({ force: true });
  await page.waitForTimeout(500);
  assert.doesNotMatch(page.url(), /email=|nojs|\?/);
  // getByText skips <noscript>, so look the message up by its place.
  const note = page.locator("form noscript p");
  assert.ok(await note.isVisible(), "says why it won't send");
  assert.match(await note.textContent(), /needs JavaScript/);
  assert.equal(
    await page.getByRole("button", { name: /toggle light and dark theme/i }).count(),
    0,
    "no button that does nothing",
  );
});

test("high contrast doesn't cover the line above the homepage heading", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const line = page.getByText("Scott Benson · Independent developer");
  const shown = await line.screenshot();
  await page.locator("h1").evaluate((h1) => {
    h1.style.visibility = "hidden";
    for (const child of h1.children) child.style.visibility = "hidden";
  });
  assert.ok(shown.equals(await line.screenshot()), "the heading's backing covers it");
});

test("the signup loads Turnstile only once the form is touched, then submits its response", {
  timeout: 20_000,
}, async (t) => {
  const { page, requests } = await turnstilePage(t, "pass");
  const bodies = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/subscribe")) bodies.push(request.postDataJSON());
  });
  const violations = [];
  page.on("console", (message) => {
    if (/content security policy/i.test(message.text())) violations.push(message.text());
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  assert.deepEqual(requests, [], "no Cloudflare request before the form is used");

  await signup(page);
  await page
    .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
    .waitFor({ timeout: 5_000 });
  assert.equal(requests.length, 1);
  assert.match(requests[0], /render=explicit/);
  assert.deepEqual(bodies, [
    { email: "reader@example.com", turnstileResponse: TURNSTILE_DUMMY_RESPONSE },
  ]);
  const options = await page.evaluate(() => window.__turnstile.options[0]);
  assert.equal(options.sitekey, TURNSTILE_TEST_SITE_KEY);
  assert.equal(options.appearance, "interaction-only");
  assert.equal(
    await page.evaluate(() => window.__turnstile.resets()),
    1,
    "a spent response is reset after the submit",
  );
  assert.deepEqual(violations, []);
});

test("signup uses the last typed values when the form omits both fields", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "pass");
  const bodies = [];
  await page.route("**/api/subscribe", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, body: "{}" });
  });
  for (const trapped of [false, true]) {
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    const field = await signupField(page);
    await field.fill("reader@example.com");
    if (trapped)
      await page.locator("input[name='website']").fill("https://spam.example", { force: true });
    await page.locator("footer form").evaluate((form) => {
      form.addEventListener(
        "formdata",
        ({ formData }) => {
          formData.delete("email");
          formData.delete("website");
        },
        { once: true },
      );
    });
    await page.getByRole("button", { name: "Notify me" }).click();
    await page.getByRole("button", { name: "Check your inbox" }).waitFor({ timeout: 5000 });
    assert.deepEqual(bodies, [
      { email: "reader@example.com", turnstileResponse: TURNSTILE_DUMMY_RESPONSE },
    ]);
  }
});

test("a filled honeypot shows success and never calls the API", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  const calls = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/subscribe")) calls.push(request.url());
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const field = page.getByLabel(/A note when something new ships/);
  const handle = await field.elementHandle();
  await page.waitForFunction(
    (el) => Object.keys(el).some((key) => key.startsWith("__reactProps$")),
    handle,
  );
  // Tab never reaches the trap: it's out of the tab order (a positive tabIndex would put it
  // first, not after the field), and Tab from the email field lands on the submit button.
  const trap = page.locator("input[name='website']");
  assert.equal(await trap.evaluate((el) => el.tabIndex), -1, "the trap is out of the tab order");
  // The button stays disabled until the mount effect runs, and Tab skips a disabled button.
  await page.getByRole("button", { name: "Notify me" }).and(page.locator(":enabled")).waitFor();
  await field.focus();
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => {
      const el = document.activeElement;
      return `${el?.tagName} ${el?.getAttribute("type")}`;
    }),
    "BUTTON submit",
    "the trap can't be reached with Tab",
  );
  // The trap is hidden from people, so force the fill the way a bot's script would.
  await trap.fill("https://spam.example", { force: true });
  await field.fill("bot@example.com");
  await page.getByRole("button", { name: "Notify me" }).click();
  await page
    .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
    .waitFor({ timeout: 5_000 });
  assert.equal(await page.getByRole("button", { name: "Check your inbox" }).isDisabled(), true);
  assert.deepEqual(calls, []);
});

test("a network failure shows an error and recovers", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "pass");
  let calls = 0;
  await page.route("**/api/subscribe", (route) => {
    calls += 1;
    if (calls === 1) return route.abort("failed");
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await signup(page);
  await page.getByRole("alert").filter({ hasText: "Network error" }).waitFor({ timeout: 5_000 });
  assert.equal(await page.evaluate(() => window.__turnstile.resets()), 1, "the widget was reset");
  const submit = page.getByRole("button", { name: "Notify me" });
  assert.equal(await submit.isEnabled(), true);
  await submit.click();
  await page
    .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
    .waitFor({ timeout: 5_000 });
  assert.equal(calls, 2);
});

const DUPLICATE_MESSAGE =
  "That address has signed up before, so I won't send another email. Check your inbox and spam for the first one, or write to hello@codeswhat.com.";

test("an address already on the list is not told a new email is coming", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "pass");
  await page.route("**/api/subscribe", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ message: DUPLICATE_MESSAGE, duplicate: true }),
    }),
  );
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await signup(page);
  const note = page.getByRole("status").filter({ hasText: "signed up before" });
  await note.waitFor({ timeout: 5_000 });
  assert.equal((await note.textContent()).trim(), DUPLICATE_MESSAGE);
  assert.equal(await page.getByText("Almost done").count(), 0);
  const done = page.getByRole("button", { name: "Already signed up" });
  assert.equal(await done.isDisabled(), true, "the form stays finished");
  assert.equal(await page.getByRole("button", { name: "Check your inbox" }).count(), 0);
  assert.equal(await note.getAttribute("data-state"), "success");
  const overflow = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    form: (() => {
      const form = document.querySelector("form");
      return form.scrollWidth - form.clientWidth;
    })(),
  }));
  assert.deepEqual(overflow, { page: 0, form: 0 }, "no horizontal scroll at 320px");
});

test("a signup request that never answers times out and the form can retry", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "pass");
  let calls = 0;
  await page.route("**/api/subscribe", (route) => {
    calls += 1;
    if (calls === 1) return new Promise(() => {});
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ message: "ok" }),
    });
  });
  await page.clock.install();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  // An error message from an earlier try is cleared once the next one starts.
  await signup(page, "a@b");
  await page.getByRole("alert").filter({ hasText: "valid email" }).waitFor({ timeout: 5_000 });
  // The deadline is armed just before the POST, so don't move the clock until it's out.
  const posted = page.waitForRequest("**/api/subscribe", { timeout: 5_000 });
  await signup(page);
  await posted;
  const waiting = page.getByRole("button", { name: "Subscribing..." });
  await waiting.waitFor({ timeout: 5_000 });
  assert.equal(await waiting.isDisabled(), true);
  assert.equal(await (await signupField(page)).isDisabled(), true);
  const note = page
    .locator("form", { has: page.locator("#signup-email") })
    .locator("p[data-state]");
  assert.equal(await note.getAttribute("data-state"), "loading");
  assert.equal(await note.textContent(), "");
  await page.clock.fastForward(16_000);
  await page.getByRole("alert").filter({ hasText: "That took too long" }).waitFor({
    timeout: 5_000,
  });
  const submit = page.getByRole("button", { name: "Notify me" });
  assert.equal(await submit.isEnabled(), true);
  await submit.click();
  await page
    .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
    .waitFor({ timeout: 5_000 });
  assert.equal(calls, 2);
});

test("a response whose body stalls after the headers times out too", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "pass");
  // Playwright's route.fulfill can't hold a body open, so the page's fetch is swapped
  // for one that answers with headers and a stream that only ends if the request aborts.
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    window.__stalledBodies = 0;
    window.fetch = (input, init) => {
      if (!String(input?.url ?? input).includes("/api/subscribe")) return real(input, init);
      window.__stalledBodies += 1;
      const body = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () =>
            controller.error(new DOMException("aborted", "AbortError")),
          );
        },
      });
      return Promise.resolve(
        new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
      );
    };
  });
  await page.clock.install();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await signup(page);
  await page.waitForFunction(() => window.__stalledBodies === 1);
  await page.clock.fastForward(16_000);
  await page.getByRole("alert").filter({ hasText: "That took too long" }).waitFor({
    timeout: 5_000,
  });
  assert.equal(await page.getByText("Check your inbox").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Notify me" }).isEnabled(), true);
});

test("a rejected verification shows an error and resets the widget for another try", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "reject");
  const statuses = [];
  page.on("response", (response) => {
    if (response.url().includes("/api/subscribe")) statuses.push(response.status());
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await signup(page);
  await page.getByRole("alert").filter({ hasText: "Verification failed" }).waitFor({
    timeout: 5_000,
  });
  assert.deepEqual(statuses, [403]);
  assert.equal(await page.evaluate(() => window.__turnstile.resets()), 1);
  await page.getByRole("button", { name: "Notify me" }).click();
  await page.waitForFunction(() => window.__turnstile.resets() === 2, undefined, {
    timeout: 5_000,
  });
  assert.deepEqual(statuses, [403, 403], "the form stays usable after a failure");
});

test("a blocked or failing widget explains itself and never calls the API", {
  timeout: 20_000,
}, async (t) => {
  for (const mode of ["blocked", "error"]) {
    const { page } = await turnstilePage(t, mode);
    const calls = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/subscribe")) calls.push(request.url());
    });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await signup(page);
    await page
      .getByRole("alert")
      .filter({ hasText: "Couldn't finish the human check" })
      .waitFor({ timeout: 5_000 });
    assert.deepEqual(calls, [], mode);
    assert.equal(await page.getByRole("button", { name: "Notify me" }).isEnabled(), true, mode);
  }
});

test("a script that loads without Turnstile does not poison the next attempt", {
  timeout: 20_000,
}, async (t) => {
  const { page, requests } = await turnstilePage(t, "empty-then-pass");
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  // Touching the form starts the first (empty) load, which fails quietly; the
  // submit must fetch the script again instead of reusing the failed load.
  await signup(page);
  await page
    .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
    .waitFor({ timeout: 5_000 });
  assert.equal(requests.length, 2, "the failed load was not cached");
});

test("a stalled Turnstile script times out instead of leaving the form disabled", {
  timeout: 20_000,
}, async (t) => {
  const { page, requests } = await turnstilePage(t, "stall");
  await page.clock.install();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await signup(page);
  await page.waitForFunction(() =>
    document.querySelector("script[src*='challenges.cloudflare.com']"),
  );
  await page.clock.fastForward(16_000);
  await page
    .getByRole("alert")
    .filter({ hasText: "Couldn't finish the human check" })
    .waitFor({ timeout: 5_000 });
  assert.equal(await page.getByRole("button", { name: "Notify me" }).isEnabled(), true);
  assert.equal(await page.locator("script[src*='challenges.cloudflare.com']").count(), 0);
  assert.equal(requests.length, 1);
});

// Submits with Enter, so focus is on the field when the form disables it.
async function submitByKeyboard(page, email = "reader@example.com") {
  const field = await signupField(page);
  await page.getByRole("button", { name: "Notify me" }).and(page.locator(":enabled")).waitFor();
  await field.fill(email);
  await field.press("Enter");
  return field;
}

const emailHasFocus = (page) =>
  page.waitForFunction(() => document.activeElement?.id === "signup-email", undefined, {
    timeout: 5_000,
  });

const marking = async (field) => ({
  invalid: await field.getAttribute("aria-invalid"),
  describedby: await field.getAttribute("aria-describedby"),
});
const UNMARKED = { invalid: null, describedby: null };

test("a service error gives focus back to the email field and doesn't mark it", {
  timeout: 30_000,
}, async (t) => {
  for (const [name, fail, text] of [
    [
      "503",
      (route) =>
        route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "Signup is unavailable right now." }),
        }),
      "Signup is unavailable",
    ],
    ["network", (route) => route.abort("failed"), "Network error"],
  ]) {
    const { page } = await turnstilePage(t, "pass");
    let held = Promise.resolve();
    await page.route("**/api/subscribe", async (route) => {
      await held;
      await fail(route);
    });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    const field = await submitByKeyboard(page);
    await page.getByRole("alert").filter({ hasText: text }).waitFor({ timeout: 5_000 });
    await emailHasFocus(page);
    assert.deepEqual(await marking(field), UNMARKED, name);
    // The same again with the button. A disabled button only loses focus at the next
    // rendering update, so hold the reply until it has.
    let release;
    held = new Promise((resolve) => {
      release = resolve;
    });
    await page.getByRole("button", { name: "Notify me" }).click();
    await page.getByRole("button", { name: "Subscribing..." }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => document.activeElement === document.body, undefined, {
      timeout: 5_000,
    });
    release();
    await page.getByRole("alert").filter({ hasText: text }).waitFor({ timeout: 5_000 });
    await emailHasFocus(page);
    assert.deepEqual(await marking(field), UNMARKED, name);
  }
});

test("a timed out signup gives focus back to the email field", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "pass");
  await page.route("**/api/subscribe", () => new Promise(() => {}));
  await page.clock.install();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  const posted = page.waitForRequest("**/api/subscribe", { timeout: 5_000 });
  const field = await submitByKeyboard(page);
  await posted;
  await page.clock.fastForward(16_000);
  await page.getByRole("alert").filter({ hasText: "That took too long" }).waitFor({
    timeout: 5_000,
  });
  await emailHasFocus(page);
  assert.deepEqual(await marking(field), UNMARKED);
});

test("giving focus back after a failed human check doesn't fetch Turnstile again", {
  timeout: 20_000,
}, async (t) => {
  const { page, requests } = await turnstilePage(t, "blocked");
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const field = await submitByKeyboard(page);
  await page.getByRole("alert").filter({ hasText: "human check" }).waitFor({ timeout: 5_000 });
  await emailHasFocus(page);
  assert.deepEqual(await marking(field), UNMARKED);
  const fetched = requests.length;
  await page.waitForTimeout(500);
  assert.equal(requests.length, fetched, "the refocus started no new load");
  // The visitor's own focus still does.
  const again = page.waitForRequest(`${TURNSTILE_SCRIPT_URL}**`, { timeout: 5_000 });
  await field.blur();
  await field.focus();
  await again;
});

test("an error doesn't take focus from where the visitor moved it", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "withhold");
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await submitByKeyboard(page);
  await page.getByRole("button", { name: "Subscribing..." }).waitFor({ timeout: 5_000 });
  await page.waitForFunction(() => window.__turnstile?.options.length === 1);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  const elsewhere = page.locator("footer a[href^='mailto:']");
  await elsewhere.focus();
  await page.evaluate(() => window.__turnstile.options[0]["error-callback"]());
  await page.getByRole("alert").filter({ hasText: "human check" }).waitFor({ timeout: 5_000 });
  await page.getByRole("button", { name: "Notify me" }).and(page.locator(":enabled")).waitFor();
  assert.equal(await elsewhere.evaluate((el) => el === document.activeElement), true);
});

test("a rejected address is marked invalid and described until it's edited", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "pass");
  await page.route("**/api/subscribe", (route) =>
    route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error: "Please use a permanent email address" }),
    }),
  );
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  // One the form rejects itself, then one the server rejects.
  for (const [email, text] of [
    ["a@b", "valid email address"],
    ["reader@example.com", "permanent email address"],
  ]) {
    const field = await submitByKeyboard(page, email);
    await page.getByRole("alert").filter({ hasText: text }).waitFor({ timeout: 5_000 });
    const { invalid, describedby } = await marking(field);
    assert.equal(invalid, "true", email);
    assert.match(await page.locator(`[id="${describedby}"]`).textContent(), new RegExp(text));
    await emailHasFocus(page);
    await field.press("End");
    await field.press("x");
    assert.deepEqual(await marking(field), UNMARKED, `${email}: cleared by an edit`);
  }
});

const UNMOUNT_MARKER = "test: unmount the signup form";

// The footer form lives in the (site) shell, which no client-side route change unmounts: the
// only other shell is the 404 page, and the router reloads the document to get there. So make
// the form's own state update throw during render. The error boundary replaces the tree, which
// unmounts the form the way a route change would. The page reports that error; tests drop it
// with ignoreUnmountMarker.
async function unmountSignupForm(page) {
  await page.evaluate((message) => {
    const field = document.querySelector("footer input[name='email']");
    const key = Object.keys(field).find((name) => name.startsWith("__reactFiber$"));
    for (let fiber = field[key]; fiber; fiber = fiber.return) {
      for (let hook = fiber.memoizedState; hook && typeof hook === "object"; hook = hook.next) {
        const dispatch = hook.queue?.dispatch;
        if (typeof dispatch !== "function") continue;
        dispatch(() => {
          throw new Error(message);
        });
        return;
      }
    }
    throw new Error("no state hook above the signup form");
  }, UNMOUNT_MARKER);
  await page.locator("footer input[name='email']").waitFor({ state: "detached" });
}

const ignoreUnmountMarker = (errors) =>
  errors.filter((message) => !message.includes(UNMOUNT_MARKER));

test("leaving the page removes the rendered Turnstile widget", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "withhold");
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await (await signupField(page)).focus();
  await page.waitForFunction(() => window.__turnstile?.options.length === 1);
  assert.deepEqual(await page.evaluate(() => window.__turnstile.removed), []);
  // Unmounting the form must not reload the page.
  await page.evaluate(() => {
    window.__stillHere = true;
  });
  await unmountSignupForm(page);
  assert.equal(await page.evaluate(() => window.__stillHere), true, "no full reload");
  await page.waitForFunction(() => window.__turnstile.removed.length > 0);
  assert.deepEqual(await page.evaluate(() => window.__turnstile.removed), ["widget-1"]);
  assert.deepEqual(ignoreUnmountMarker(errors), []);
});

test("leaving the page while the Turnstile script loads renders nothing", {
  timeout: 20_000,
}, async (t) => {
  const { page, requests, release } = await turnstilePage(t, "hold");
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await (await signupField(page)).focus();
  await page.waitForFunction(() =>
    document.querySelector("script[src*='challenges.cloudflare.com']"),
  );
  await page.evaluate(() => {
    window.__stillHere = true;
  });
  await unmountSignupForm(page);
  assert.equal(await page.evaluate(() => window.__stillHere), true, "no full reload");
  await page.evaluate(() => {
    window.__scriptLoaded = new Promise((resolve) => {
      document
        .querySelector("script[src*='challenges.cloudflare.com']")
        .addEventListener("load", () => resolve(), { once: true });
    });
  });
  release();
  await page.evaluate(() => window.__scriptLoaded);
  assert.equal(await page.evaluate(() => typeof window.turnstile), "object");
  assert.equal(requests.length, 1);
  assert.deepEqual(await page.evaluate(() => window.__turnstile.options.length), 0);
  assert.deepEqual(ignoreUnmountMarker(errors), []);
});

test("a challenge answered before the 120s wait ends still submits", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "withhold");
  const bodies = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/subscribe")) bodies.push(request.postDataJSON());
  });
  await page.clock.install();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await signup(page);
  await page.waitForFunction(() => window.__turnstile?.options.length === 1);
  await page.clock.fastForward(119_000);
  assert.deepEqual(bodies, []);
  await page.evaluate(
    (value) => window.__turnstile.options[0].callback(value),
    TURNSTILE_DUMMY_RESPONSE,
  );
  await page
    .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
    .waitFor({ timeout: 5_000 });
  assert.deepEqual(bodies, [
    { email: "reader@example.com", turnstileResponse: TURNSTILE_DUMMY_RESPONSE },
  ]);
});

test("a challenge withheld past 120s shows the failure and re-enables the form", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "withhold");
  const calls = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/subscribe")) calls.push(request.url());
  });
  await page.clock.install();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await signup(page);
  await page.waitForFunction(() => window.__turnstile?.options.length === 1);
  await page.clock.fastForward(121_000);
  await page
    .getByRole("alert")
    .filter({ hasText: "Couldn't finish the human check" })
    .waitFor({ timeout: 5_000 });
  assert.deepEqual(calls, []);
  assert.equal(await page.getByRole("button", { name: "Notify me" }).isEnabled(), true);
});

test("a widget that fails to render is rendered again on the next try", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "throw-then-pass");
  await page.route("**/api/subscribe", (route) => route.fulfill({ status: 200, body: "{}" }));
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await (await signupField(page)).focus();
  await page.waitForFunction(() => window.__turnstile?.options.length === 1);
  await signup(page);
  await page
    .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
    .waitFor({ timeout: 5_000 });
  assert.equal(await page.evaluate(() => window.__turnstile.options.length), 2);
});

test("a widget that failed before the visitor submitted is reset and tried again", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "error-then-pass");
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const bodies = [];
  await page.route("**/api/subscribe", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  // Touching the field renders the widget, which errors with nobody waiting on it.
  await (await signupField(page)).focus();
  await page.waitForFunction(() => window.__turnstile?.errored === true);
  await signup(page);
  await page
    .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
    .waitFor({ timeout: 5_000 });
  assert.deepEqual(bodies, [
    { email: "reader@example.com", turnstileResponse: TURNSTILE_DUMMY_RESPONSE },
  ]);
  assert.ok((await page.evaluate(() => window.__turnstile.resets())) >= 1);
  assert.deepEqual(errors, []);
});

test("an old 120s challenge timer doesn't cancel a newer wait", { timeout: 30_000 }, async (t) => {
  const { page } = await turnstilePage(t, "manual");
  const answers = [
    { status: 503, body: { error: "Try later" } },
    { status: 503, body: { error: "Try later" } },
    { status: 200, body: { ok: true } },
  ];
  let calls = 0;
  await page.route("**/api/subscribe", (route) => {
    const { status, body } = answers[calls];
    calls += 1;
    return route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  });
  await page.clock.install();
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  // Waits for the form to be waiting on the widget, then answers it. The tick uses a
  // message channel because the page's timers are on the fake clock.
  const answer = async (kind) => {
    await page.getByRole("button", { name: "Subscribing..." }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => window.__turnstile?.options.length >= 1);
    await page.evaluate(async (which) => {
      await new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(0);
      });
      window.__turnstile.answer(which);
    }, kind);
  };
  const notify = () => page.getByRole("button", { name: "Notify me" });
  const tryLater = () => page.getByRole("alert").filter({ hasText: "Try later" });

  await signup(page);
  await answer("pass");
  await tryLater().waitFor({ timeout: 5_000 });
  await page.clock.fastForward(60_000);
  await notify().click();
  await page.getByRole("button", { name: "Subscribing..." }).waitFor({ timeout: 5_000 });
  // The first wait's 120s timer would fire here.
  await page.clock.fastForward(61_000);
  await answer("pass");
  await waitUntil(() => calls === 2, "the second request");
  await tryLater().waitFor({ timeout: 5_000 });

  await notify().click();
  await answer("error");
  await page
    .getByRole("alert")
    .filter({ hasText: "Couldn't finish the human check" })
    .waitFor({ timeout: 5_000 });
  await page.clock.fastForward(60_000);
  await notify().click();
  await page.getByRole("button", { name: "Subscribing..." }).waitFor({ timeout: 5_000 });
  await page.clock.fastForward(61_000);
  await answer("pass");
  await page
    .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
    .waitFor({ timeout: 5_000 });
  assert.equal(calls, 3);
});

test("an answer that expired is never sent", { timeout: 30_000 }, async (t) => {
  for (const ending of ["expired-callback", "timeout-callback"]) {
    const { page } = await turnstilePage(t, "withhold");
    const sent = [];
    await page.route("**/api/subscribe", (route) => {
      sent.push(route.request().postDataJSON().turnstileResponse);
      return route.fulfill({ status: 200, body: "{}" });
    });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await (await signupField(page)).focus();
    await page.waitForFunction(() => window.__turnstile?.options.length === 1);
    await page.evaluate((name) => {
      const [widget] = window.__turnstile.options;
      widget.callback("OLD");
      widget[name]();
    }, ending);
    await signup(page);
    await page.getByRole("button", { name: "Subscribing..." }).waitFor({ timeout: 5_000 });
    await page.evaluate(() => window.__turnstile.options[0].callback("NEW"));
    await page
      .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
      .waitFor({ timeout: 5_000 });
    assert.deepEqual(sent, ["NEW"], ending);
  }
});

test("a widget that fails while the form is waiting says so right away", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "withhold");
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await signup(page);
  await page.getByRole("button", { name: "Subscribing..." }).waitFor({ timeout: 5_000 });
  await page.waitForFunction(() => window.__turnstile?.options.length === 1);
  // Let the form start waiting for the answer before the widget gives up.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await page.evaluate(() => window.__turnstile.options[0]["error-callback"]());
  await page.getByRole("alert").filter({ hasText: "human check" }).waitFor({ timeout: 5_000 });
});

test("the human check follows the page's theme, not the system's", {
  timeout: 20_000,
}, async (t) => {
  for (const [system, chosen] of [
    ["light", "dark"],
    ["dark", "light"],
  ]) {
    const { page } = await turnstilePage(t, "withhold");
    await page.emulateMedia({ colorScheme: system });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    const field = await signupField(page);
    await page.getByRole("button", { name: /toggle light and dark theme/i }).click();
    await field.focus();
    await page.waitForFunction(() => window.__turnstile?.options.length === 1);
    assert.equal(await page.evaluate(() => window.__turnstile.options[0].theme), chosen);
  }
});

test("an address that grows past the limit in lowercase is refused", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  // A dotted capital I is one character that lowercases to two.
  await signup(page, `\u0130${"a".repeat(241)}@example.com`);
  await page.getByRole("alert").filter({ hasText: "too long" }).waitFor({ timeout: 5_000 });
});

test("a bot that fills the trap before the page is ready still sends nothing", {
  timeout: 20_000,
}, async (t) => {
  const page = await localPage(t);
  const calls = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/subscribe")) calls.push(request.url());
  });
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/_next/**/*.js", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(baseUrl, { waitUntil: "commit" });
  const trap = page.locator("input[name='website']");
  await trap.fill("https://spam.example", { force: true });
  release();
  await signup(page, "bot@example.com");
  await page
    .getByText("Almost done. Check your inbox and click the link to confirm your signup.")
    .waitFor({ timeout: 5_000 });
  assert.equal(await trap.inputValue(), "https://spam.example");
  assert.deepEqual(calls, []);
});

test("a missing verification response tells the visitor to refresh", {
  timeout: 20_000,
}, async (t) => {
  const { page } = await turnstilePage(t, "pass");
  await page.route("**/api/subscribe", (route) =>
    route.fulfill({
      status: 422,
      contentType: "application/json",
      body: JSON.stringify({
        error: "Verification did not load. Refresh the page, then try again.",
      }),
    }),
  );
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await signup(page);
  await page.getByRole("alert").filter({ hasText: "Refresh the page" }).waitFor({ timeout: 5_000 });
});

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "x-xss-protection": "0",
  "strict-transport-security": "max-age=63072000",
};

function inlineScriptBodies(html) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter(([, attributes, body]) => body && !/\bsrc\s*=/.test(attributes))
    .filter(([, attributes]) => !/type="(?!module|text\/javascript)[^"]*"/.test(attributes))
    .map(([, , body]) => body);
}

test("every page serves one identical static CSP that hashes each inline script", {
  timeout: 60_000,
}, async () => {
  const sitemap = await (
    await fetch(`${baseUrl}/sitemap.xml`, { signal: AbortSignal.timeout(5_000) })
  ).text();
  const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
    ([, loc]) => new URL(loc).pathname,
  );
  assert.ok(paths.includes("/") && paths.includes("/support"));
  assert.ok(paths.length > 3);
  let expected;
  // The studio pages answer 404 in production but prerender their own HTML and scripts.
  const notFound = ["/no-such-page", "/studio/balloon", "/studio/coin"];
  for (const path of [...paths, ...notFound, "/"]) {
    const response = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(10_000) });
    assert.equal(response.status, notFound.includes(path) ? 404 : 200, path);
    const policy = response.headers.get("content-security-policy") ?? "";
    expected ??= policy;
    assert.equal(policy, expected, `${path} serves the same CSP as every other route`);
    assert.ok(
      Buffer.byteLength(policy, "utf8") < 4096,
      `${path} CSP is ${Buffer.byteLength(policy, "utf8")} bytes; it is sent on every response, so keep it under 4096 (Flight push scripts must be merged before hashing)`,
    );
    const scriptSrc = policy
      .split(";")
      .map((directive) => directive.trim())
      .find((directive) => directive.startsWith("script-src "));
    assert.ok(scriptSrc, `${path} must set script-src`);
    assert.doesNotMatch(scriptSrc, /'unsafe-inline'|'nonce-|__CSP_INLINE_SCRIPT_HASHES__/, path);
    assert.ok(scriptSrc.includes("https://e.codeswhat.com"), path);
    assert.ok(scriptSrc.includes("https://challenges.cloudflare.com"), path);
    const bodies = inlineScriptBodies(await response.text());
    assert.ok(
      bodies.some((body) => body.includes("self.__next_f")),
      `${path} has Flight data`,
    );
    assert.ok(bodies.length >= 3, `${path} has inline scripts to cover`);
    for (const body of bodies) {
      const hash = createHash("sha256").update(body, "utf8").digest("base64");
      assert.ok(scriptSrc.includes(`'sha256-${hash}'`), `${path} script-src must hash ${hash}`);
    }
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      assert.equal(response.headers.get(name), value, `${path} ${name}`);
    }
    for (const kept of [
      "default-src 'self'",
      "connect-src 'self' https://e.codeswhat.com",
      "frame-src https://challenges.cloudflare.com",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]) {
      assert.ok(policy.includes(kept), `${path} CSP keeps ${kept}`);
    }
    assert.doesNotMatch(policy, /\*/);
  }
});

test("the homepage is prerendered and serves one static CSP", { timeout: 15_000 }, async () => {
  const first = await fetch(baseUrl, { signal: AbortSignal.timeout(5_000) });
  const second = await fetch(baseUrl, { signal: AbortSignal.timeout(5_000) });
  assert.match(first.headers.get("x-nextjs-prerender") ?? "", /^1\b/);
  assert.match(second.headers.get("x-nextjs-prerender") ?? "", /^1\b/);
  assert.ok(first.headers.get("content-security-policy"));
  assert.equal(
    first.headers.get("content-security-policy"),
    second.headers.get("content-security-policy"),
  );
  assert.equal(await first.text(), await second.text());
});

test("the policy blocks scripts and frames from unapproved origins", {
  timeout: 15_000,
}, async (t) => {
  const page = await localPage(t);
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const result = await page.evaluate(async () => {
    const inject = (element, attribute) =>
      new Promise((resolve) => {
        const onViolation = (event) => {
          if (event.blockedURI.startsWith("https://evil.example")) {
            document.removeEventListener("securitypolicyviolation", onViolation);
            resolve(event.effectiveDirective);
          }
        };
        document.addEventListener("securitypolicyviolation", onViolation);
        setTimeout(() => resolve(null), 2_000);
        element.setAttribute(attribute, "https://evil.example/x.js");
        document.body.append(element);
      });
    return {
      script: await inject(document.createElement("script"), "src"),
      frame: await inject(document.createElement("iframe"), "src"),
    };
  });
  assert.equal(result.script, "script-src-elem");
  assert.equal(result.frame, "frame-src");
});

test("subscription rejects nonobject and malformed bodies without calling a provider", {
  timeout: 15_000,
}, async () => {
  const bodies = ["null", "[]", '"hello"', "42", "false", "{bad json", "{}"];
  for (const [index, body] of bodies.entries()) {
    const response = await fetch(`${baseUrl}/api/subscribe`, {
      signal: AbortSignal.timeout(5_000),
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${index + 1}` },
      body,
    });
    assert.equal(response.status, 400, `${body} is invalid input, not a server error`);
    assert.equal(typeof (await response.json()).error, "string");
  }
});

test("subscription requires a Turnstile response that Cloudflare accepts", {
  timeout: 15_000,
}, async () => {
  const email = "reader@example.com";
  const cases = [
    { name: "missing", body: { email }, status: 422 },
    { name: "empty", body: { email, turnstileResponse: "" }, status: 422 },
    { name: "not a string", body: { email, turnstileResponse: 7 }, status: 422 },
    { name: "refused", body: { email, turnstileResponse: "forged" }, status: 403 },
    {
      name: "accepted",
      body: { email, turnstileResponse: TURNSTILE_DUMMY_RESPONSE },
      status: 200,
    },
    {
      name: "invalid address wins over the check",
      body: { email: "not-an-email", turnstileResponse: TURNSTILE_DUMMY_RESPONSE },
      status: 400,
    },
  ];
  for (const [index, { name, body, status }] of cases.entries()) {
    const response = await fetch(`${baseUrl}/api/subscribe`, {
      signal: AbortSignal.timeout(5_000),
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${index + 1}` },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status, name);
    const payload = await response.json();
    assert.equal(typeof (payload.message ?? payload.error), "string", name);
  }
});

test("subscription rejects cross-site and non-JSON requests without calling a provider", {
  timeout: 15_000,
}, async () => {
  const validBody = '{"email":"someone@example.com"}';
  const invalidBody = '{"email":"not-an-email"}';
  const sameOrigin = new URL(baseUrl).origin;
  const cases = [
    { name: "text/plain", headers: { "content-type": "text/plain" }, body: validBody, status: 415 },
    // A Uint8Array body keeps fetch from adding its default text/plain header.
    {
      name: "no content-type",
      headers: {},
      body: new TextEncoder().encode(validBody),
      status: 415,
    },
    {
      name: "json with charset",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: invalidBody,
      status: 400,
    },
    {
      name: "foreign origin",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: validBody,
      status: 403,
    },
    {
      name: "sec-fetch-site cross-site",
      headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
      body: validBody,
      status: 403,
    },
    {
      name: "same-origin browser",
      headers: {
        "content-type": "application/json",
        origin: sameOrigin,
        "sec-fetch-site": "same-origin",
      },
      body: invalidBody,
      status: 400,
    },
  ];
  for (const [index, { name, headers, body, status }] of cases.entries()) {
    const response = await fetch(`${baseUrl}/api/subscribe`, {
      signal: AbortSignal.timeout(5_000),
      method: "POST",
      headers: { ...headers, "x-forwarded-for": `198.51.100.${index + 1}` },
      body,
    });
    assert.equal(response.status, status, name);
    assert.equal(typeof (await response.json()).error, "string", name);
  }
});

test("Conga Crawler links to the App Store on the homepage and its own plate", async (t) => {
  const page = await localPage(t);
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const plate = page.locator("article[aria-labelledby='plate-conga-crawler']");
  assert.equal(await plate.getByText("Coming soon", { exact: true }).count(), 0);
  assert.equal(
    await plate.getByRole("link", { name: /Visit/ }).getAttribute("href"),
    "https://apps.apple.com/app/id6795247827",
  );
  if (process.env.BROWSER_ARTIFACT_DIR) {
    await plate.screenshot({
      path: `${process.env.BROWSER_ARTIFACT_DIR}/conga-${engineName}-plate.png`,
    });
  }
  await plate.getByRole("link", { name: "Field notes", exact: true }).click();
  await page.waitForURL(`${baseUrl}/projects/conga-crawler`);
  assert.equal(await page.getByRole("heading", { name: "Conga Crawler", exact: true }).count(), 1);
  assert.equal(await page.getByText("Coming soon", { exact: true }).count(), 0);
  assert.equal(
    await page
      .getByRole("img", { name: /silver-helmeted knight beside a yellow-eyed skeleton/ })
      .count(),
    1,
  );
  assert.equal(
    await page.getByRole("link", { name: /Repository|Docs|Read the full README/ }).count(),
    0,
  );
  assert.equal(
    await page.getByRole("link", { name: /Get it on the App Store/ }).getAttribute("href"),
    "https://apps.apple.com/app/id6795247827",
  );
  assert.equal(await page.locator('a[href*="conga-crawler"][href*="github.com"]').count(), 0);
  assert.equal(await page.getByText("Funded from the shared pool.", { exact: true }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.BROWSER_ARTIFACT_DIR) {
    assert.equal(await page.getByRole("banner").count(), 1);
    assert.equal(
      await page.getByRole("heading", { name: "Conga Crawler", exact: true }).count(),
      1,
    );
    await page.screenshot({
      path: `${process.env.BROWSER_ARTIFACT_DIR}/conga-${engineName}-mobile-top.png`,
    });
    await page.getByRole("link", { name: /Get it on the App Store/ }).scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `${process.env.BROWSER_ARTIFACT_DIR}/conga-${engineName}-mobile-status.png`,
    });
  }
});

// PostHog. CI builds with fixture public config, so the SDK initializes in every context
// here. The proxy host is routed locally and nothing reaches the real network.
const POSTHOG_ORIGIN = "https://e.codeswhat.com";
const POSTHOG_WEB_VITALS_PATH = fileURLToPath(
  new URL("../node_modules/posthog-js/dist/web-vitals.js", import.meta.url),
);
// posthog-js drops events from headless browsers by user agent and by navigator.webdriver.
const POSTHOG_BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const POSTHOG_EVENT_KEYS = new Set([
  "token",
  "distinct_id",
  "$cookieless_mode",
  "$process_person_profile",
  "schema_version",
  "site",
  "surface",
  "path",
  "$raw_user_agent",
  "$host",
  "$current_url",
  "$pathname",
  "$referring_domain",
  "utm_source",
  "utm_medium",
  "utm_campaign",
]);

function decodePostHogBody(request) {
  const raw = request.postDataBuffer();
  if (!raw) return [];
  const text = (raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString("utf8");
  const body = JSON.parse(text);
  const events = Array.isArray(body) ? body : Array.isArray(body.batch) ? body.batch : [body];
  return events.filter((event) => event && typeof event.event === "string");
}

// A context with PostHog's proxy host answered locally. Everything else off-origin is aborted
// like localPage. `requests` lists every request that reached the proxy host, `events` the
// decoded capture payloads.
async function posthogPage(t, { privacy } = {}) {
  const context = await browser.newContext({ userAgent: POSTHOG_BROWSER_UA });
  t.after(() => context.close());
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "webdriver", {
      get: () => false,
      configurable: true,
    });
  });
  if (privacy) {
    await context.addInitScript((signal) => {
      const [name, value] = signal === "gpc" ? ["globalPrivacyControl", true] : ["doNotTrack", "1"];
      Object.defineProperty(Navigator.prototype, name, { get: () => value, configurable: true });
    }, privacy);
  }
  const requests = [];
  const events = [];
  // Our own script files that contain the SDK, found by a string only it has.
  const sdkFiles = [];
  context.on("response", async (response) => {
    const url = new URL(response.url());
    if (url.origin !== baseUrl || !url.pathname.endsWith(".js")) return;
    const body = await response.text().catch(() => "");
    if (body.includes("web-vitals")) sdkFiles.push(url.pathname);
  });
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === baseUrl) return route.continue();
    return route.abort();
  });
  await context.route(`${POSTHOG_ORIGIN}/**`, (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    requests.push({ method: request.method(), pathname });
    if (pathname.endsWith("/web-vitals.js")) {
      return route.fulfill({
        status: 200,
        contentType: "text/javascript",
        body: readFileSync(POSTHOG_WEB_VITALS_PATH),
      });
    }
    if (request.method() === "POST") events.push(...decodePostHogBody(request));
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  return { page: await context.newPage(), requests, events, sdkFiles };
}

// posthog-js batches captures and flushes on a timer, so wait on the condition itself.
async function waitUntil(condition, description) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`Timed out waiting for ${description}`);
}

const pageviewPaths = (events) =>
  events.filter((event) => event.event === "$pageview").map((event) => event.properties.path);

test("PostHog sends a sanitized pageview with no query string or raw URL", {
  timeout: 30_000,
}, async (t) => {
  const { page, requests, events, sdkFiles } = await posthogPage(t);
  await page.goto(
    `${baseUrl}/?utm_source=github&utm_campaign=customer-12345678&secret=abc123&gclid=zz`,
    {
      waitUntil: "networkidle",
    },
  );
  await waitUntil(() => pageviewPaths(events).length > 0, "the $pageview");

  const pageview = events.find((event) => event.event === "$pageview");
  assert.equal(pageview.properties.path, "/");
  assert.equal(pageview.properties.$pathname, "/");
  assert.equal(pageview.properties.$current_url, "https://codeswhat.com/");
  assert.equal(pageview.properties.utm_source, "github");
  assert.equal(pageview.properties.site, "codeswhat");
  assert.equal(pageview.properties.surface, "marketing");
  assert.equal(pageview.properties.schema_version, 1);
  assert.equal("utm_campaign" in pageview.properties, false);
  for (const key of Object.keys(pageview.properties)) {
    assert.ok(POSTHOG_EVENT_KEYS.has(key), `unexpected $pageview property ${key}`);
  }
  assert.doesNotMatch(
    JSON.stringify(events),
    /secret=|abc123|customer-12345678|gclid|127\.0\.0\.1:\d+\//,
  );
  const html = await (await fetch(baseUrl)).text();
  assert.ok(sdkFiles.length > 0, "the SDK was downloaded");
  for (const file of sdkFiles) assert.ok(!html.includes(file), `${file} loads after the page`);
  // The slim build only has web vitals because the extension is registered by hand.
  await waitUntil(
    () => requests.some((request) => request.pathname.endsWith("/web-vitals.js")),
    "the web-vitals extension to load",
  );

  // Our own checks of the site carry a label that reports filter out.
  const check = await posthogPage(t);
  await check.page.goto(`${baseUrl}/?utm_source=codeswhat-test`, { waitUntil: "networkidle" });
  const clickGithub = () =>
    check.page.evaluate(() => {
      const github = document.querySelector('header a[href^="https://github.com/"]');
      github.addEventListener("click", (event) => event.preventDefault(), { once: true });
      github.click();
    });
  await clickGithub();
  const href = await check.page.locator('main a[href^="/projects/"]').first().getAttribute("href");
  await check.page.locator(`main a[href="${href}"]`).first().click();
  await check.page.waitForURL(`${baseUrl}${href}`);
  await clickGithub();
  const labelled = () =>
    check.events
      .filter(({ event }) => event === "$pageview" || event === "cta activated")
      .map(({ event, properties }) => `${event} ${properties.path} ${properties.utm_source}`);
  await waitUntil(() => labelled().length >= 4, "the labelled events");
  assert.deepEqual(
    labelled().sort(),
    [
      "$pageview / codeswhat-test",
      "cta activated / codeswhat-test",
      `$pageview ${href} codeswhat-test`,
      `cta activated ${href} codeswhat-test`,
    ].sort(),
  );
});

test("a visitor who moves on before PostHog loads keeps their campaign and the right pages", {
  timeout: 30_000,
}, async (t) => {
  const { page, events } = await posthogPage(t);
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  let heldFiles = 0;
  await page.route(`${baseUrl}/_next/**/*.js`, async (route) => {
    const response = await route.fetch();
    if ((await response.text()).includes("web-vitals")) {
      heldFiles += 1;
      await held;
    }
    await route.fulfill({ response });
  });
  await page.goto(`${baseUrl}/?utm_source=github&utm_campaign=LAUNCH&secret=abc123`, {
    waitUntil: "load",
  });
  await waitUntil(() => heldFiles > 0, "the SDK to be requested");
  await page.evaluate(() => {
    const github = document.querySelector('header a[href^="https://github.com/"]');
    github.addEventListener("click", (event) => event.preventDefault());
    github.click();
  });
  const href = await page.locator('main a[href^="/projects/"]').first().getAttribute("href");
  await page.locator(`main a[href="${href}"]`).first().click();
  await page.waitForURL(`${baseUrl}${href}`);
  release();

  // They can go out in separate requests, so the order they arrive in isn't fixed.
  const seen = () =>
    events
      .filter(({ event }) => event === "$pageview" || event === "cta activated")
      .map(({ event, properties }) => `${event} ${properties.path} ${properties.utm_source}`);
  await waitUntil(() => seen().length >= 3, "the held events");
  assert.deepEqual(
    seen().sort(),
    ["$pageview / github", `$pageview ${href} github`, "cta activated / github"].sort(),
  );
  for (const item of events.filter(
    ({ event }) => event === "$pageview" || event === "cta activated",
  )) {
    assert.equal(item.properties.utm_campaign, "launch");
  }
  assert.doesNotMatch(JSON.stringify(events), /secret=|abc123/);
});

test("PostHog sends the destination path on client navigation and on Back", {
  timeout: 30_000,
}, async (t) => {
  const { page, events } = await posthogPage(t);
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  const href = await page.locator('main a[href^="/projects/"]').first().getAttribute("href");
  assert.match(href, /^\/projects\/[a-z0-9-]+$/);
  await page.locator(`main a[href="${href}"]`).first().click();
  await page.waitForURL(`${baseUrl}${href}`);
  await page.goBack();
  await page.waitForURL(`${baseUrl}/`);
  await waitUntil(() => pageviewPaths(events).length >= 3, "three pageviews");
  assert.deepEqual(pageviewPaths(events), ["/", href, "/"]);
});

test("a signup the server can't explain gets a plain message and a fixed error class", {
  timeout: 30_000,
}, async (t) => {
  const { page, events } = await posthogPage(t);
  await turnstilePage(t, "pass", page);
  await page.route("**/api/subscribe", (route) =>
    route.fulfill({ status: 503, contentType: "text/html", body: "<h1>Bad gateway</h1>" }),
  );
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await signup(page);
  await page
    .getByRole("alert")
    .filter({ hasText: "Something went wrong. Try again." })
    .waitFor({ timeout: 5_000 });
  const signups = () => events.filter(({ event }) => event === "newsletter submitted");
  await waitUntil(() => signups().length > 0, "the signup event");
  assert.equal(signups()[0].properties.result, "error");
  assert.equal(signups()[0].properties.error_class, "unavailable");
  assert.doesNotMatch(JSON.stringify(events), /reader@example|Bad gateway/);
});

test("each kind of signup refusal gets its own error class", { timeout: 30_000 }, async (t) => {
  const { page, events } = await posthogPage(t);
  await turnstilePage(t, "pass", page);
  const answers = [
    [429, "application/json", JSON.stringify({ error: "Too many tries" }), "Too many tries"],
    [400, "application/json", JSON.stringify({ error: "Bad address" }), "Bad address"],
    [
      422,
      "application/json",
      JSON.stringify({ error: "Refresh and try again" }),
      "Refresh and try again",
    ],
    [
      403,
      "application/json",
      JSON.stringify({ error: "Verification failed" }),
      "Verification failed",
    ],
    [502, "application/json", "null", "Something went wrong. Try again."],
  ];
  let calls = 0;
  await page.route("**/api/subscribe", (route) => {
    const [status, contentType, body] = answers[calls];
    calls += 1;
    return route.fulfill({ status, contentType, body });
  });
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await signup(page);
  for (const [index, [, , , text]] of answers.entries()) {
    if (index > 0) await page.getByRole("button", { name: "Notify me" }).click();
    await page.getByRole("alert").filter({ hasText: text }).waitFor({ timeout: 5_000 });
  }
  assert.equal(calls, 5);
  const signups = () => events.filter(({ event }) => event === "newsletter submitted");
  await waitUntil(() => signups().length >= 5, "five signup events");
  assert.deepEqual(
    signups().map(({ properties }) => properties.error_class),
    ["rate_limited", "invalid_email", "verification_missing", "verification_failed", "unavailable"],
  );
  assert.deepEqual(
    signups().map(({ properties }) => properties.result),
    ["error", "error", "error", "error", "error"],
  );
});

test("signup events say what happened, and a recovered form says it's done", {
  timeout: 30_000,
}, async (t) => {
  const { page, events } = await posthogPage(t);
  await turnstilePage(t, "pass", page);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const bodies = [];
  let calls = 0;
  await page.route("**/api/subscribe", (route) => {
    calls += 1;
    if (calls === 1) return route.abort("failed");
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, message: "Subscribed" }),
    });
  });
  const address = `R${"a".repeat(241)}@Example.com`;
  assert.equal(address.length, 254);
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await signup(page, address);
  await page.getByRole("alert").filter({ hasText: "Network error" }).waitFor({ timeout: 5_000 });
  const signups = () => events.filter(({ event }) => event === "newsletter submitted");
  await waitUntil(() => signups().length >= 1, "the failure event");
  assert.equal(signups()[0].properties.result, "error");
  assert.equal(signups()[0].properties.error_class, "network");

  await page.getByRole("button", { name: "Notify me" }).click();
  const done = "Almost done. Check your inbox and click the link to confirm your signup.";
  const note = page.getByRole("status").filter({ hasText: "Check your inbox" });
  await note.waitFor({ timeout: 5_000 });
  assert.equal((await note.textContent()).trim(), done, "not the server's own message");
  const subscribed = page.getByRole("button", { name: "Check your inbox" });
  assert.equal(await subscribed.isVisible(), true);
  assert.equal(await subscribed.isDisabled(), true);
  assert.equal(await (await signupField(page)).inputValue(), "");
  assert.deepEqual(
    bodies.map((body) => body.email),
    [address.toLowerCase()],
  );
  await waitUntil(() => signups().length >= 2, "the success event");
  assert.equal(signups()[1].properties.result, "success");
  assert.equal(Object.hasOwn(signups()[1].properties, "error_class"), false);
  assert.deepEqual(errors, []);
});

test("PostHog sends a sanitized CTA event", { timeout: 30_000 }, async (t) => {
  const { page, events } = await posthogPage(t);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(baseUrl, { waitUntil: "networkidle" });
  await page.evaluate(() => document.addEventListener("click", (event) => event.preventDefault()));
  await page
    .getByRole("link", { name: /^GitHub/ })
    .first()
    .click();
  await waitUntil(() => events.some((event) => event.event === "cta activated"), "the CTA event");
  const cta = events.find((event) => event.event === "cta activated");
  assert.equal(cta.properties.cta_id, "github_org");
  assert.equal(cta.properties.path, "/");
  // no caller passes its own onClick, so the click handler has to cope with none
  assert.deepEqual(errors, []);
});

test("PostHog sends sanitized support CTA events from /support", { timeout: 30_000 }, async (t) => {
  const { page, events } = await posthogPage(t);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${baseUrl}/support`, { waitUntil: "networkidle" });
  // Both links open a new tab; keep the click on this page so the test only sees the event.
  await page.evaluate(() => document.addEventListener("click", (event) => event.preventDefault()));
  await page.getByRole("link", { name: /^Sponsor CodesWhat on GitHub/ }).click();
  await page.locator('a[href^="https://buy.stripe.com/"]').first().click();
  const ctas = () => events.filter(({ event }) => event === "cta activated");
  await waitUntil(() => ctas().length >= 2, "both support CTA events");
  const sent = ctas().map(({ properties }) => [
    properties.cta_id,
    properties.placement,
    properties.path,
  ]);
  assert.deepEqual(sent[0], ["sponsors_github", "support", "/support"]);
  assert.match(sent[1][0], /^support_(?:monthly|once)-\d+$/);
  assert.deepEqual(sent[1].slice(1), ["support", "/support"]);
  assert.deepEqual(errors, []);
});

for (const [signal, label] of [
  ["gpc", "Global Privacy Control"],
  ["dnt", "Do Not Track"],
]) {
  test(`PostHog stays silent under ${label}`, { timeout: 30_000 }, async (t) => {
    const { page, requests, events, sdkFiles } = await posthogPage(t, { privacy: signal });
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.evaluate(() =>
      document.addEventListener("click", (event) => event.preventDefault()),
    );
    // An initialized SDK fetches its web-vitals extension during page load and flushes its
    // queue on a timer, so any request here means tracking was not suppressed.
    await page
      .getByRole("link", { name: /^GitHub/ })
      .first()
      .click();
    await page.locator('main a[href^="/projects/"]').first().click();
    await page.waitForURL(/\/projects\//);
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pagehide"));
    });
    await page.waitForLoadState("networkidle");
    assert.deepEqual(requests, []);
    assert.deepEqual(events, []);
    assert.deepEqual(sdkFiles, []);
  });
}
