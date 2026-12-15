import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("inlineScripts keeps classic and module scripts whatever the type quoting or case", () => {
  const html = [
    "<script>none()</script>",
    '<script type="">empty()</script>',
    '<script type="text/javascript">text()</script>',
    '<script type="application/javascript">app()</script>',
    '<script type="module">dq()</script>',
    "<script type='module'>sq()</script>",
    "<script type=module>bare()</script>",
    '<script type=" Module ">padded()</script>',
    '<script type="TEXT/JAVASCRIPT">upper()</script>',
    '<script id="a" type = "module">spaced()</script>',
  ].join("");
  assert.deepEqual(inlineScripts(html), [
    "none()",
    "empty()",
    "text()",
    "app()",
    "dq()",
    "sq()",
    "bare()",
    "padded()",
    "upper()",
    "spaced()",
  ]);
});

test("inlineScripts skips data blocks, external scripts and empty bodies, and keeps whole bodies", () => {
  const html = [
    '<script type="application/ld+json">{"a":1}</script>',
    '<script type="importmap">{}</script>',
    '<script type="text/plain">x</script>',
    "<script type=application/json>{}</script>",
    '<script type = "application/json">{}</script>',
    '<script src="/a.js"></script>',
    '<script src ="/b.js">ignored()</script>',
    '<script async src= "/c.js">ignored()</script>',
    "<script></script>",
    "<script>\n  const a = 1;\n  go(a)\n</script>",
  ].join("");
  assert.deepEqual(inlineScripts(html), ["\n  const a = 1;\n  go(a)\n"]);
});

test("mergeFlightScripts leaves an unterminated trailing push exactly as it was", () => {
  const html = `<html>${push("a")}<script>self.__next_f.push([1,"b"]`;
  assert.equal(mergeFlightScripts(html), html);
});

const scratchOutputs = (dirName) => {
  const work = mkdtempSync(join(tmpdir(), dirName));
  const write = (name, content) => {
    const file = join(work, name);
    writeFileSync(file, content);
    return file;
  };
  return { work, write };
};

test("collectHashes counts a prerender's own pathname and only real HTML files", () => {
  const { work, write } = scratchOutputs("csp-cover-");
  try {
    const page = write("p.html", "<html><script>pageOne()</script></html>");
    const stat = write("s.html", "<html><script>staticOne()</script></html>");
    const text = write("robots.txt", "not html <script>never()</script>");
    const { list, pages } = collectHashes({
      prerenders: [prerender("/p/x", "/p/[slug]", page)],
      staticFiles: [
        { pathname: "/static", filePath: stat },
        { pathname: "/robots.txt", filePath: text },
      ],
      appPages: [{ pathname: "/p/x" }, { pathname: "/static" }, { pathname: "/robots.txt" }],
    });
    assert.equal(pages, 2);
    assert.equal(list.length, 2);

    assert.throws(
      () =>
        collectHashes({
          prerenders: [
            prerender("/", "/", page),
            prerender("/data", "/data", write("d.json", "{}")),
          ],
          staticFiles: [],
          appPages: [{ pathname: "/" }, { pathname: "/data" }],
        }),
      /not prerendered: \/data/,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("collectHashes covers /_not-found only through the static /404 page", () => {
  const { work, write } = scratchOutputs("csp-404-");
  try {
    const home = write("home.html", "<html><script>home()</script></html>");
    const notFound = write("404.html", "<html><script>missing()</script></html>");
    const outputs = (staticFiles) => ({
      prerenders: [prerender("/", "/", home)],
      staticFiles,
      appPages: [{ pathname: "/" }, { pathname: "/_not-found" }],
    });
    assert.equal(collectHashes(outputs([{ pathname: "/404", filePath: notFound }])).pages, 2);
    assert.throws(() => collectHashes(outputs([])), /not prerendered: \/_not-found/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("collectHashes names every offender and refuses empty or script-less builds", () => {
  const { work, write } = scratchOutputs("csp-fail-");
  try {
    const home = write("home.html", "<html><script>home()</script></html>");
    const bare = write("bare.html", "<html>no scripts</html>");
    assert.throws(
      () =>
        collectHashes({
          prerenders: [prerender("/a", "/a", undefined), prerender("/b", "/b", undefined)],
          staticFiles: [],
          appPages: [],
        }),
      /no HTML to hash: \/a, \/b$/,
    );
    assert.throws(
      () =>
        collectHashes({
          prerenders: [prerender("/", "/", home)],
          staticFiles: [],
          appPages: [{ pathname: "/live" }, { pathname: "/other" }],
        }),
      /not prerendered: \/live, \/other$/,
    );
    assert.throws(
      () => collectHashes({ prerenders: [], staticFiles: [], appPages: [] }),
      /no prerendered HTML files/,
    );
    assert.throws(
      () =>
        collectHashes({
          prerenders: [prerender("/", "/", bare)],
          staticFiles: [],
          appPages: [{ pathname: "/" }],
        }),
      /no inline scripts found/,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

const buildContext = (work, write, { routing, manifest, outputs }) => {
  const distDir = join(work, "dist");
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, "routes-manifest.json"), manifest ?? `{"csp":"${PLACEHOLDER}"}`);
  return {
    distDir,
    routing,
    outputs: outputs ?? {
      prerenders: [prerender("/", "/", write("home.html", "<html><script>home()</script></html>"))],
      staticFiles: [],
      appPages: [{ pathname: "/" }],
    },
  };
};

test("onBuildComplete fills only the placeholder header and leaves other headers and routes alone", async () => {
  const { work, write } = scratchOutputs("csp-headers-");
  try {
    const headers = {
      "x-frame-options": "DENY",
      "x-list": ["a", "b"],
      "x-count": 3,
      "content-security-policy": `script-src ${PLACEHOLDER}`,
    };
    const ctx = buildContext(work, write, {
      routing: {
        beforeMiddleware: [{ src: "/no-headers" }, { headers }],
        notAList: { headers: { ignored: PLACEHOLDER } },
      },
    });
    await adapter.onBuildComplete(ctx);
    assert.match(headers["content-security-policy"], /^script-src 'sha256-[A-Za-z0-9+/=]+'$/);
    assert.equal(headers["x-frame-options"], "DENY");
    assert.deepEqual(headers["x-list"], ["a", "b"]);
    assert.equal(headers["x-count"], 3);
    assert.equal(ctx.routing.notAList.headers.ignored, PLACEHOLDER);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("onBuildComplete requires the placeholder exactly once in the routing headers and the manifest", async () => {
  const { work, write } = scratchOutputs("csp-count-");
  try {
    const withHeaders = (list, manifest) =>
      buildContext(work, write, { routing: { beforeMiddleware: list }, manifest });
    const csp = () => ({ headers: { "content-security-policy": `script-src ${PLACEHOLDER}` } });
    await assert.rejects(
      adapter.onBuildComplete(withHeaders([csp(), csp()])),
      /one routing header, found 2/,
    );
    await assert.rejects(
      adapter.onBuildComplete(withHeaders([{ headers: { "x-other": "1" } }])),
      /one routing header, found 0/,
    );
    await assert.rejects(
      adapter.onBuildComplete(withHeaders([csp()], "{}")),
      /exactly once in routes-manifest\.json/,
    );
    await assert.rejects(
      adapter.onBuildComplete(withHeaders([csp()], `${PLACEHOLDER}${PLACEHOLDER}`)),
      /exactly once in routes-manifest\.json/,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("only the static /404 skips merging, and unmerged prerenders keep their recorded size", async () => {
  const { work, write } = scratchOutputs("csp-sizes-");
  try {
    const flight = `<html>${push("a")}${push("b")}</html>`;
    const plain = "<html><script>plain()</script></html>";
    const mergeable = write("static.html", flight);
    const page = write("page.html", plain);
    const other = write("other.html", `<html><script>other()</script></html>`);
    const unmerged = { ...prerender("/", "/", page), htmlSize: 999 };
    const elsewhere = { ...prerender("/o", "/o", other), htmlSize: 777 };
    const templated = prerender("/t/[slug]", "/t/[slug]", undefined);
    const ctx = buildContext(work, write, {
      routing: { beforeMiddleware: [{ headers: { csp: PLACEHOLDER } }] },
      outputs: {
        prerenders: [unmerged, elsewhere, templated],
        staticFiles: [{ pathname: "/static", filePath: mergeable }],
        appPages: [{ pathname: "/" }, { pathname: "/o" }, { pathname: "/static" }],
      },
    });
    await adapter.onBuildComplete(ctx);
    assert.notEqual(readFileSync(mergeable, "utf8"), flight);
    assert.equal(inlineScripts(readFileSync(mergeable, "utf8")).length, 1);
    assert.equal(readFileSync(page, "utf8"), plain);
    assert.equal(unmerged.htmlSize, 999);
    assert.equal(elsewhere.htmlSize, 777);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("a merge only updates the size of the prerender that owns the merged file", async () => {
  const { work, write } = scratchOutputs("csp-owner-");
  try {
    const flight = `<html>${push("a")}${push("b")}</html>`;
    const file = write("owner.html", flight);
    const other = write("other.html", "<html><script>other()</script></html>");
    const owner = { ...prerender("/", "/", file), htmlSize: Buffer.byteLength(flight, "utf8") };
    const bystander = { ...prerender("/o", "/o", other), htmlSize: 777 };
    const ctx = buildContext(work, write, {
      routing: { beforeMiddleware: [{ headers: { csp: PLACEHOLDER } }] },
      outputs: {
        prerenders: [prerender("/t/[slug]", "/t/[slug]", undefined), owner, bystander],
        staticFiles: [],
        appPages: [{ pathname: "/" }, { pathname: "/o" }],
      },
    });
    await adapter.onBuildComplete(ctx);
    assert.equal(owner.htmlSize, Buffer.byteLength(readFileSync(file, "utf8"), "utf8"));
    assert.notEqual(owner.htmlSize, Buffer.byteLength(flight, "utf8"));
    assert.equal(bystander.htmlSize, 777);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("a delegate with named exports and no default still gets modifyConfig", async () => {
  const delegateFile = join(dir, "named-delegate.mjs");
  writeFileSync(
    delegateFile,
    "export function modifyConfig(config) { return { ...config, delegated: true }; }\n",
  );
  process.env.NEXT_ADAPTER_PATH = delegateFile;
  const { default: wrapping } = await import("../csp-adapter.mjs?named-delegate");
  process.env.NEXT_ADAPTER_PATH = adapterFile;
  assert.deepEqual(await wrapping.modifyConfig({ marker: true }, {}), {
    marker: true,
    delegated: true,
  });
});

test("without NEXT_ADAPTER_PATH there is no delegate and the config passes through", async () => {
  const saved = process.env.NEXT_ADAPTER_PATH;
  delete process.env.NEXT_ADAPTER_PATH;
  try {
    const { default: plain } = await import("../csp-adapter.mjs?no-delegate");
    const config = { marker: true };
    assert.equal(plain.name, "csp-hashes");
    assert.equal(await plain.modifyConfig(config, {}), config);
  } finally {
    if (saved !== undefined) process.env.NEXT_ADAPTER_PATH = saved;
  }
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
