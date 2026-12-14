import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

// The self-delegation case needs the variable set before the module is first evaluated.
const adapterFile = fileURLToPath(new URL("../csp-adapter.mjs", import.meta.url));
process.env.NEXT_ADAPTER_PATH = adapterFile;
const {
  default: adapter,
  collectHashes,
  inlineScripts,
  mergeFlightScripts,
  PLACEHOLDER,
} = await import("../csp-adapter.mjs");

const dir = mkdtempSync(join(tmpdir(), "csp-adapter-"));
const htmlFile = (name, body) => {
  const file = join(dir, name);
  writeFileSync(file, `<html><script>${body}</script><script src="/x.js"></script></html>`);
  return file;
};
const prerender = (pathname, route, filePath) => ({
  pathname,
  route,
  fallback: filePath ? { filePath } : undefined,
});

test("hashes every inline script when all prerenders have HTML", () => {
  const outputs = {
    prerenders: [
      prerender("/", "/", htmlFile("a.html", "one()")),
      prerender("/p/x", "/p/[slug]", htmlFile("b.html", "two()")),
      prerender("/p/[slug]", "/p/[slug]", undefined),
    ],
    staticFiles: [],
    appPages: [{ pathname: "/" }, { pathname: "/p/[slug]" }, { pathname: "/p/[slug].rsc" }],
  };
  const { list, pages } = collectHashes(outputs);
  assert.equal(pages, 2);
  assert.equal(list.length, 2);
  assert.ok(list.every((hash) => /^'sha256-[A-Za-z0-9+/=]+'$/.test(hash)));
});

test("fails when one instance of a route has no HTML, even if a sibling does", () => {
  const outputs = {
    prerenders: [
      prerender("/p/x", "/p/[slug]", htmlFile("c.html", "three()")),
      prerender("/p/y", "/p/[slug]", undefined),
    ],
    staticFiles: [],
    appPages: [{ pathname: "/p/[slug]" }],
  };
  assert.throws(() => collectHashes(outputs), /no HTML to hash: \/p\/y/);
});

test("fails when an app page has no HTML behind it", () => {
  const outputs = {
    prerenders: [prerender("/", "/", htmlFile("d.html", "four()"))],
    staticFiles: [],
    appPages: [{ pathname: "/" }, { pathname: "/live" }],
  };
  assert.throws(() => collectHashes(outputs), /not prerendered: \/live/);
});

// Next escapes `<` in the payload as \u003c.
const push = (chunk) =>
  `<script>self.__next_f.push(${JSON.stringify([1, chunk]).replaceAll("<", "\\u003c")})</script>`;
const runFlight = (scripts) => {
  const context = { self: { __next_f: [] } };
  for (const body of scripts) vm.runInNewContext(body, context);
  return context.self.__next_f;
};

test("mergeFlightScripts joins adjacent pushes in order and runs the same", () => {
  const chunks = ['a:"x"\n', 'b:["</div>"]\n', "c:1\n"];
  const html = `<html><script>(self.__next_f=self.__next_f||[]).push([0])</script>${chunks.map(push).join("")}</html>`;
  const merged = mergeFlightScripts(html);
  const before = inlineScripts(html);
  const after = inlineScripts(merged);
  assert.equal(before.length, 4);
  assert.equal(after.length, 2);
  assert.equal(after[0], before[0]);
  // The arrays come from another vm realm, so compare serialized.
  assert.equal(JSON.stringify(runFlight(after)), JSON.stringify(runFlight(before)));
});

test("mergeFlightScripts leaves non-adjacent, attributed and other scripts alone", () => {
  const html = [
    "<script>document.documentElement.dataset.theme='dark'</script>",
    push("one"),
    " ",
    push("two"),
    `<script nonce="n">self.__next_f.push([1,"three"])</script>`,
    push("four"),
    `<script type="application/ld+json">{"a":1}</script>`,
    push("five"),
    "<div></div>",
    push("six"),
    '<script src="/x.js"></script>',
    push("seven"),
  ].join("");
  assert.equal(mergeFlightScripts(html), html);
});

test("mergeFlightScripts returns html with nothing to merge unchanged", () => {
  const html = `<html><script>a()</script>${push("solo")}</html>`;
  assert.equal(mergeFlightScripts(html), html);
  assert.equal(mergeFlightScripts("<html></html>"), "<html></html>");
});

test("onBuildComplete hashes the merged files on disk before the delegate runs", async () => {
  const work = mkdtempSync(join(tmpdir(), "csp-merge-"));
  const file = join(work, "page.html");
  const original = `<html>${push("a\u00e9\u4e2d")}${push("b")}${push("c")}</html>`;
  writeFileSync(file, original);
  const untouched = join(work, "plain.html");
  writeFileSync(untouched, "<html><script>x()</script></html>");
  const sized = { ...prerender("/", "/", file), htmlSize: Buffer.byteLength(original, "utf8") };
  const unsized = prerender("/also", "/", file);
  const notFoundHtml = `<html>${push("n1")}${push("n2")}</html>`;
  const notFound = join(work, "404.html");
  writeFileSync(notFound, notFoundHtml);
  const distDir = join(work, "dist");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(distDir);
  writeFileSync(join(distDir, "routes-manifest.json"), `{"csp":"${PLACEHOLDER}"}`);
  const headers = { "content-security-policy": `script-src ${PLACEHOLDER}` };
  await adapter.onBuildComplete({
    distDir,
    routing: { beforeMiddleware: [{ headers }] },
    outputs: {
      prerenders: [sized, unsized],
      staticFiles: [
        { pathname: "/plain", filePath: untouched },
        { pathname: "/404", filePath: notFound },
      ],
      appPages: [{ pathname: "/" }],
    },
  });
  const written = readFileSync(file, "utf8");
  assert.notEqual(written, original);
  assert.equal(inlineScripts(written).length, 1);
  assert.notEqual(Buffer.byteLength(written, "utf8"), written.length);
  assert.equal(sized.htmlSize, Buffer.byteLength(written, "utf8"));
  assert.equal("htmlSize" in unsized, false);
  // The static 404 is left alone: `next start` renders its own copy unmerged.
  assert.equal(readFileSync(notFound, "utf8"), notFoundHtml);
  const expected = [
    ...inlineScripts(written),
    ...inlineScripts(readFileSync(untouched, "utf8")),
    ...inlineScripts(notFoundHtml),
  ]
    .map((body) => `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`)
    .sort()
    .join(" ");
  assert.equal(headers["content-security-policy"], `script-src ${expected}`);
  assert.equal(readFileSync(untouched, "utf8"), "<html><script>x()</script></html>");
  rmSync(work, { recursive: true, force: true });
});

test("the delegate runs last and sees merged HTML, its new size and the filled CSP", async () => {
  const delegateFile = join(dir, "delegate.mjs");
  writeFileSync(
    delegateFile,
    `import { readFileSync } from "node:fs";
export default {
  onBuildComplete(ctx) {
    const [prerender] = ctx.outputs.prerenders;
    ctx.seen = {
      html: readFileSync(prerender.fallback.filePath, "utf8"),
      size: prerender.htmlSize,
      csp: ctx.routing.beforeMiddleware[0].headers["content-security-policy"],
    };
  },
};
`,
  );
  // The adapter reads the variable when it's evaluated, so load a second copy of it.
  process.env.NEXT_ADAPTER_PATH = delegateFile;
  const { default: wrapping } = await import("../csp-adapter.mjs?delegate");
  process.env.NEXT_ADAPTER_PATH = adapterFile;

  const distDir = mkdtempSync(join(dir, "delegate-dist-"));
  writeFileSync(join(distDir, "routes-manifest.json"), `{"csp":"${PLACEHOLDER}"}`);
  const page = join(dir, "delegate.html");
  const push = (n) => `<script>self.__next_f.push([1,"${n}"])</script>`;
  writeFileSync(page, `<html>${push(1)}${push(2)}</html>`);
  const ctx = {
    distDir,
    routing: {
      beforeMiddleware: [{ headers: { "content-security-policy": `script-src ${PLACEHOLDER}` } }],
    },
    outputs: {
      prerenders: [{ ...prerender("/", "/", page), htmlSize: 1 }],
      staticFiles: [],
      appPages: [{ pathname: "/" }],
    },
  };
  await wrapping.onBuildComplete(ctx);
  assert.equal(
    ctx.seen.html,
    '<html><script>self.__next_f.push([1,"1"]);self.__next_f.push([1,"2"])</script></html>',
  );
  assert.equal(ctx.seen.size, Buffer.byteLength(ctx.seen.html, "utf8"));
  assert.match(ctx.seen.csp, /^script-src 'sha256-[A-Za-z0-9+/=]+'$/);
});

test("NEXT_ADAPTER_PATH pointing at the adapter itself does not recurse", async () => {
  const config = { marker: true };
  assert.equal(await adapter.modifyConfig(config, {}), config);

  const distDir = join(dir, "dist");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(distDir);
  writeFileSync(join(distDir, "routes-manifest.json"), `{"csp":"${PLACEHOLDER}"}`);
  const headers = { "content-security-policy": `script-src ${PLACEHOLDER}` };
  await adapter.onBuildComplete({
    distDir,
    routing: { beforeMiddleware: [{ headers }] },
    outputs: {
      prerenders: [prerender("/", "/", htmlFile("e.html", "five()"))],
      staticFiles: [],
      appPages: [{ pathname: "/" }],
    },
  });
  assert.match(headers["content-security-policy"], /^script-src 'sha256-/);
  assert.doesNotMatch(readFileSync(join(distDir, "routes-manifest.json"), "utf8"), /__CSP/);
  rmSync(dir, { recursive: true, force: true });
});
