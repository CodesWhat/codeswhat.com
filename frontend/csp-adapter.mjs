// Next build adapter that fills the CSP's inline-script hashes. Next writes inline <script>
// tags into every prerendered page (chunk bootstrap, Flight pushes, our theme-init) and their
// text changes with each build, so next.config.ts ships a placeholder and this swaps in the
// hashes once the HTML exists. Next 16.5 emits one Flight `self.__next_f.push(...)` script per
// chunk (up to ~55 a page), which would put ~150 extra hashes in a header sent on every
// response, so adjacent pushes are merged into one script on disk before anything is hashed.
//
// Vercel builds through its own adapter, which it points at via NEXT_ADAPTER_PATH. Next
// loads only one adapter, so this one takes that slot and delegates every hook to Vercel's
// (or to nothing, for a plain `next build`). The hashes go into the routing headers before the
// delegate sees them, and into routes-manifest.json for `next start`.
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PLACEHOLDER = "__CSP_INLINE_SCRIPT_HASHES__";

const JS_TYPES = new Set(["", "text/javascript", "application/javascript", "module"]);

// Inline classic or module scripts only. Data blocks such as ld+json never execute.
export function inlineScripts(html) {
  const scripts = [];
  for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\bsrc\s*=/.test(attributes)) continue;
    const type = attributes.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/);
    const value = (type?.[1] ?? type?.[2] ?? type?.[3] ?? "").trim().toLowerCase();
    if (!JS_TYPES.has(value)) continue;
    if (body === "") continue;
    scripts.push(body);
  }
  return scripts;
}

const SCRIPT_END = "</script>";
const FLIGHT_CALL = "self.__next_f.push(";
const FLIGHT_START = `<script>${FLIGHT_CALL}`;
const FLIGHT_JOINT = SCRIPT_END + FLIGHT_START;

// Joins directly adjacent attribute-less Flight push scripts into one, in order. Anything
// else, including scripts separated by markup or whitespace, stays byte-identical. Next
// escapes `<` in the Flight payload, so the first `</script>` always ends the script and the
// joint can't appear inside a string literal.
export function mergeFlightScripts(html) {
  let merged = "";
  let at = 0;
  for (;;) {
    const start = html.indexOf(FLIGHT_START, at);
    const end = start === -1 ? -1 : html.indexOf(SCRIPT_END, start);
    if (end === -1) return merged + html.slice(at);
    merged += html.slice(at, end);
    at = end;
    while (html.startsWith(FLIGHT_JOINT, at)) {
      const next = at + FLIGHT_JOINT.length;
      const nextEnd = html.indexOf(SCRIPT_END, next);
      if (nextEnd === -1) return merged + html.slice(at);
      merged += `;${FLIGHT_CALL}${html.slice(next, nextEnd)}`;
      at = nextEnd;
    }
  }
}

function fail(message) {
  throw new Error(`csp-adapter: ${message}`);
}

// Next's own default for adapterPath is this variable, and Vercel's builder sets it, so it
// still holds the delegate's path when this adapter is loaded in its place.
const delegatePath = process.env.NEXT_ADAPTER_PATH;
let delegatePromise;
function loadDelegate() {
  if (!delegatePath) return Promise.resolve(undefined);
  delegatePromise ??= (async () => {
    const resolved = realpathSync(createRequire(import.meta.url).resolve(delegatePath));
    // Pointing the variable at this file would make the adapter delegate to itself forever.
    if (resolved === realpathSync(fileURLToPath(import.meta.url))) return undefined;
    const mod = await import(pathToFileURL(resolved).href);
    return mod.default ?? mod;
  })();
  return delegatePromise;
}

// Validates the build outputs and returns the HTML files to hash. Throws before any file is
// touched.
function htmlFilesToHash(outputs) {
  const files = new Set();
  // Pathnames that have HTML behind them: a prerender, the route a prerender was built from
  // (dynamic segments), or a static HTML file. _not-found is served from the static 404.
  const covered = new Set();
  const htmlLess = new Set();
  for (const prerender of outputs.prerenders) {
    const file = prerender.fallback?.filePath;
    if (file?.endsWith(".html")) {
      covered.add(prerender.pathname);
      covered.add(prerender.route);
      files.add(file);
    } else if (!file && !prerender.pathname.includes("[")) {
      // A `response: 'empty'` entry has no file and renders per request. A bracketed
      // pathname is the fallback:false template of a dynamic route, which serves nothing.
      htmlLess.add(prerender.pathname);
    }
  }
  if (htmlLess.size > 0) fail(`prerenders have no HTML to hash: ${[...htmlLess].join(", ")}`);
  for (const file of outputs.staticFiles) {
    covered.add(file.pathname);
    if (file.filePath.endsWith(".html")) files.add(file.filePath);
  }
  if (covered.has("/404")) covered.add("/_not-found");
  // An app page with no HTML behind it renders per request, so its inline scripts can't be
  // hashed ahead of time and would be blocked.
  const dynamic = outputs.appPages
    .map((page) => page.pathname)
    .filter((pathname) => !pathname.endsWith(".rsc") && !covered.has(pathname));
  if (dynamic.length > 0) fail(`app pages are not prerendered: ${dynamic.join(", ")}`);
  if (files.size === 0) fail("no prerendered HTML files in the build outputs");
  return files;
}

function hashFiles(files) {
  const hashes = new Set();
  for (const file of files) {
    for (const body of inlineScripts(readFileSync(file, "utf8"))) {
      hashes.add(`'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`);
    }
  }
  if (hashes.size === 0) fail("no inline scripts found; the prerendered pages look wrong");
  return { list: [...hashes].sort(), pages: files.size };
}

export function collectHashes(outputs) {
  return hashFiles(htmlFilesToHash(outputs));
}

// Rewrites each file with its Flight scripts merged, then hashes what is on disk, so the
// served bytes and the hashes can't diverge.
function mergeAndCollectHashes(outputs) {
  const files = htmlFilesToHash(outputs);
  // `next start` answers unknown paths by rendering the not-found page per request, with one
  // script per Flight chunk, so the static 404 keeps its own pushes and hashes to match them.
  const notFound = new Set(
    outputs.staticFiles.filter((file) => file.pathname === "/404").map((file) => file.filePath),
  );
  for (const file of files) {
    if (notFound.has(file)) continue;
    const html = readFileSync(file, "utf8");
    const merged = mergeFlightScripts(html);
    if (merged === html) continue;
    writeFileSync(file, merged);
    // Next records the shell's byte size on each prerender, and the delegate copies it.
    const size = Buffer.byteLength(merged, "utf8");
    for (const prerender of outputs.prerenders) {
      if (prerender.fallback?.filePath === file && typeof prerender.htmlSize === "number") {
        prerender.htmlSize = size;
      }
    }
  }
  return hashFiles(files);
}

function* routeHeaders(routing) {
  for (const routes of Object.values(routing)) {
    if (!Array.isArray(routes)) continue;
    for (const route of routes) {
      if (route.headers) yield route.headers;
    }
  }
}

const adapter = {
  name: "csp-hashes",

  async modifyConfig(config, ctx) {
    const delegate = await loadDelegate();
    return delegate?.modifyConfig ? delegate.modifyConfig(config, ctx) : config;
  },

  async onBuildComplete(ctx) {
    const { list, pages } = mergeAndCollectHashes(ctx.outputs);
    const replacement = list.join(" ");

    let replaced = 0;
    for (const headers of routeHeaders(ctx.routing)) {
      for (const [key, value] of Object.entries(headers)) {
        if (typeof value === "string" && value.includes(PLACEHOLDER)) {
          headers[key] = value.replaceAll(PLACEHOLDER, replacement);
          replaced += 1;
        }
      }
    }
    if (replaced !== 1) {
      fail(`expected the CSP placeholder in one routing header, found ${replaced}`);
    }

    // `next start` reads response headers from here rather than from the adapter's routing.
    const manifestPath = join(ctx.distDir, "routes-manifest.json");
    const manifest = readFileSync(manifestPath, "utf8");
    if (manifest.split(PLACEHOLDER).length !== 2) {
      fail("expected the CSP placeholder exactly once in routes-manifest.json");
    }
    writeFileSync(manifestPath, manifest.replace(PLACEHOLDER, replacement));

    console.log(`csp-adapter: ${list.length} inline script hashes from ${pages} prerendered pages`);

    const delegate = await loadDelegate();
    if (delegate?.onBuildComplete) await delegate.onBuildComplete(ctx);
  },
};

export default adapter;
