import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { BASE_URL } from "../lib/site-config.ts";
import { supportLinksFrom, TIERS, tiersWith, validLink } from "../lib/support.ts";
import { runs } from "./fuzz-runs.mjs";

// Property tests for the support-link parser. CODESWHAT_SUPPORT_LINKS is an env
// value we don't control the shape of, and every link it yields becomes an href,
// so these check that nothing but a plain Stripe https link ever gets through.

const TIER_IDS = new Set(TIERS.map((tier) => tier.id));
const STRIPE_HOSTS = new Set(["buy.stripe.com", "donate.stripe.com"]);

function assertSafeLink(link: unknown) {
  assert.equal(typeof link, "string");
  const url = new URL(link as string);
  assert.equal(url.protocol, "https:");
  assert.ok(STRIPE_HOSTS.has(url.hostname), url.hostname);
  assert.equal(url.username, "");
  assert.equal(url.password, "");
  assert.equal(url.port, "");
  assert.ok(url.pathname.length > 1);
}

const host = fc.oneof(
  fc.constantFrom(
    "buy.stripe.com",
    "donate.stripe.com",
    "BUY.STRIPE.COM",
    "buy.stripe.com.",
    "stripe.com",
    "evil.buy.stripe.com",
    "buy.stripe.com.evil.example",
    "buystripe.com",
  ),
  fc.domain(),
);
const urlLike = fc
  .record({
    scheme: fc.constantFrom("https", "http", "HTTPS", "javascript", "data", "ftp", ""),
    userinfo: fc.constantFrom("", "u@", "u:p@", "buy.stripe.com@", ":@"),
    host,
    port: fc.constantFrom("", ":443", ":80", ":8443", ":0", ":"),
    path: fc.constantFrom("", "/", "/x", "/b/test_123", "//evil.example/x", "/%2e%2e/x", "?q=1"),
    tail: fc.constantFrom("", "#frag", "?a=b"),
  })
  .map((p) => `${p.scheme}://${p.userinfo}${p.host}${p.port}${p.path}${p.tail}`);
const anyLink = fc.oneof(urlLike, fc.webUrl(), fc.string());
const anyKey = fc.oneof(
  fc.constantFrom(
    ...TIER_IDS,
    "__proto__",
    "constructor",
    "prototype",
    "toString",
    "hasOwnProperty",
  ),
  fc.string(),
);

test("validLink only accepts plain https Stripe Payment Links and never throws", () => {
  fc.assert(
    fc.property(fc.oneof(anyLink, fc.anything()), (value) => {
      if (validLink(value)) assertSafeLink(value);
    }),
    { numRuns: runs(1000) },
  );
  assert.equal(validLink("https://buy.stripe.com:8443/x"), false);
  assert.equal(validLink("https://buy.stripe.com/b/abc"), true);
});

test("an accepted link still resolves to a Stripe host against the site's own base URL", () => {
  const messySchemes = fc.constantFrom(
    "https://",
    "HTTPS://",
    "https:/",
    "https:",
    "https:\\\\",
    "https:\\/",
    "https:/\\",
    " https://",
    "\thttps://",
    "\nhttps://",
    "//",
    "",
  );
  const messy = fc
    .tuple(
      messySchemes,
      fc.constantFrom("buy.stripe.com", "donate.stripe.com", "evil.example", "BUY.STRIPE.COM"),
      fc.constantFrom("/x", "/b/abc", "\\x", "/", "", "?q=1"),
      fc.constantFrom("", " ", "\n"),
    )
    .map(([scheme, hostname, path, tail]) => `${scheme}${hostname}${path}${tail}`);
  const page = `${BASE_URL}/support`;
  fc.assert(
    fc.property(fc.oneof(messy, urlLike, fc.string()), (value) => {
      if (!validLink(value)) return;
      const resolved = new URL(value, page);
      assert.ok(
        STRIPE_HOSTS.has(resolved.hostname),
        `${JSON.stringify(value)} -> ${resolved.href}`,
      );
      assert.equal(resolved.href, new URL(value).href);
    }),
    { numRuns: runs(2000) },
  );
});

test("supportLinksFrom never throws, emits only known tier ids and safe links", () => {
  const warnings: string[] = [];
  const entries = fc.array(fc.tuple(anyKey, fc.oneof(anyLink, fc.jsonValue())), { maxLength: 8 });
  const raws = fc.oneof(
    fc.string(),
    fc.jsonValue().map((value) => JSON.stringify(value)),
    // Built by hand so a "__proto__" key stays an own property, as in a real env value.
    entries.map(
      (pairs) =>
        `{${pairs.map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(",")}}`,
    ),
    fc.constantFrom(undefined, "", "null", "[]", '{"__proto__":{"monthly-5":"x"}}'),
  );
  fc.assert(
    fc.property(raws, (raw) => {
      const links = supportLinksFrom(raw, (message) => warnings.push(message));
      assert.equal(Object.getPrototypeOf(links), Object.prototype);
      assert.deepEqual(
        Object.getOwnPropertyNames(links).filter((id) => !TIER_IDS.has(id)),
        [],
      );
      for (const link of Object.values(links)) assertSafeLink(link);
      assert.equal(({} as Record<string, unknown>)["monthly-5"], undefined, "no pollution");
      assert.equal(({} as Record<string, unknown>).link, undefined);
    }),
    { numRuns: runs(1000) },
  );
});

test("a __proto__ or constructor key is dropped, not surfaced", () => {
  const link = "https://buy.stripe.com/b/abc";
  const links = supportLinksFrom(
    `{"__proto__":"${link}","constructor":"${link}","monthly-5":"${link}"}`,
  );
  assert.deepEqual(Object.keys(links), ["monthly-5"]);
  assert.equal(Object.getPrototypeOf(links), Object.prototype);
});

test("tiersWith keeps the fixed tier table and nulls anything unsafe", () => {
  const records = fc.oneof(
    fc.dictionary(anyKey, fc.oneof(anyLink, fc.anything())),
    fc.array(fc.tuple(anyKey, fc.anything())).map((pairs) => Object.fromEntries(pairs)),
    fc.jsonValue().map((value) => JSON.parse(JSON.stringify({ __proto__: value }))),
  );
  fc.assert(
    fc.property(records, (links) => {
      const tiers = tiersWith(links);
      assert.deepEqual(
        tiers.map((tier) => tier.id),
        TIERS.map((tier) => tier.id),
      );
      for (const tier of tiers) {
        if (tier.link !== null) assertSafeLink(tier.link);
      }
      assert.ok(
        TIERS.every((tier) => tier.link === null),
        "the shared table is not mutated",
      );
    }),
    { numRuns: runs(1000) },
  );
});
