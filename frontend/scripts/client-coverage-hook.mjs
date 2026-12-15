// Preload for the Chromium browser tests (node --import): records JS coverage for every page
// they open and writes per-chunk execution counts to CLIENT_COVERAGE_DIR when the process
// exits. client-coverage-report.mjs turns those into per-component numbers.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const outDir = process.env.CLIENT_COVERAGE_DIR;
if (!outDir) throw new Error("CLIENT_COVERAGE_DIR is not set");

const { chromium } = createRequire(path.join(process.cwd(), "package.json"))("playwright-core");

// Chunk path under /_next/static/ -> per-character execution count, summed over every page load.
const chunkCounts = new Map();
const pagesWithCoverage = new Set();

async function collect(page) {
  if (!pagesWithCoverage.delete(page)) return;
  let entries;
  try {
    entries = await page.coverage.stopJSCoverage();
  } catch (error) {
    if (page.isClosed()) return; // the page or browser is already gone
    throw error; // anything else would quietly undercount
  }
  for (const entry of entries) {
    const match = /\/_next\/static\/(.*\.js)/.exec(entry.url);
    if (!match || !entry.source) continue;
    const counts = new Float64Array(entry.source.length);
    // Outer ranges first, so nested (inner) ranges overwrite them with their own counts.
    const ranges = entry.functions
      .flatMap((fn) => fn.ranges)
      .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
    for (const range of ranges) counts.fill(range.count, range.startOffset, range.endOffset);
    const total = chunkCounts.get(match[1]);
    if (!total) chunkCounts.set(match[1], counts);
    else for (let i = 0; i < counts.length; i++) total[i] += counts[i];
  }
}

async function startCoverage(page) {
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  pagesWithCoverage.add(page);
}

function instrumentPage(page) {
  // Coverage stops at a navigation, so collect what ran and start a fresh recording.
  for (const method of ["goto", "reload", "goBack", "goForward"]) {
    const original = page[method].bind(page);
    page[method] = async (...args) => {
      if (pagesWithCoverage.has(page)) {
        await collect(page);
        // Let a failure here fail the test: swallowing it would drop the rest of its coverage.
        await startCoverage(page);
      }
      return original(...args);
    };
  }
  const close = page.close.bind(page);
  page.close = async (...args) => {
    await collect(page);
    return close(...args);
  };
}

const launch = chromium.launch.bind(chromium);
chromium.launch = async (...launchArgs) => {
  const browser = await launch(...launchArgs);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...contextArgs) => {
    const context = await newContext(...contextArgs);
    // Pages without JavaScript run no component code, and the coverage API needs it.
    if (contextArgs[0]?.javaScriptEnabled === false) return context;
    const newPage = context.newPage.bind(context);
    const close = context.close.bind(context);
    const pages = [];
    context.newPage = async () => {
      const page = await newPage();
      await startCoverage(page);
      instrumentPage(page);
      pages.push(page);
      return page;
    };
    context.close = async (...args) => {
      for (const page of pages) await collect(page);
      return close(...args);
    };
    return context;
  };
  const close = browser.close.bind(browser);
  browser.close = async (...args) => {
    for (const page of [...pagesWithCoverage]) await collect(page);
    return close(...args);
  };
  return browser;
};

process.on("exit", () => {
  if (chunkCounts.size === 0) return;
  mkdirSync(outDir, { recursive: true });
  const chunks = Object.fromEntries(
    [...chunkCounts].map(([name, counts]) => [name, Array.from(counts)]),
  );
  writeFileSync(path.join(outDir, `chunks-${process.pid}.json`), JSON.stringify(chunks));
});
