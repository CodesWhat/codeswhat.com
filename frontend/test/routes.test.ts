import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { buildLlmsTxt } from "../lib/llms.ts";
import { PROJECT_SLUGS } from "../lib/project-slugs.ts";
import { BASE_URL } from "../lib/site-config.ts";

// Node can't resolve the "@/" alias these route files import through.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const url = specifier.startsWith("@/")
      ? new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href
      : specifier;
    return nextResolve(url, context);
  },
});

test("robots.txt keeps the API and studio pages out and points at the sitemap", async () => {
  const { default: robots } = await import("../app/robots.ts");
  assert.deepEqual(robots(), {
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/studio/"] },
    sitemap: `${BASE_URL}/sitemap.xml`,
  });
});

test("the sitemap lists home, support and every project once", async () => {
  const { default: sitemap } = await import("../app/sitemap.ts");
  assert.deepEqual(
    sitemap().map((entry) => entry.url),
    [BASE_URL, `${BASE_URL}/support`, ...PROJECT_SLUGS.map((s) => `${BASE_URL}/projects/${s}`)],
  );
});

test("llms.txt is served as plain text", async () => {
  const { GET } = await import("../app/llms.txt/route.ts");
  const response = GET();
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(await response.text(), buildLlmsTxt());
});

test("security.txt is served as plain text with a contact and a future expiry", async () => {
  const { GET } = await import("../app/.well-known/security.txt/route.ts");
  const response = GET();
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
  const text = await response.text();
  assert.match(text, /^Contact: \S+/m);
  const expires = text.match(/^Expires: (\S+)$/m)?.[1];
  assert.ok(expires && Date.parse(expires) > Date.now());
});
