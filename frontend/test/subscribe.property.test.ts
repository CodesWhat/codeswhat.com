import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import fc from "fast-check";
import { POST } from "../app/api/subscribe/route.ts";
import { runs } from "./fuzz-runs.mjs";

// Property tests for the subscribe route. The handler takes arbitrary client bytes
// and arbitrary third-party responses (Turnstile, EmailOctopus), so these generate
// hostile input for both sides and check the invariants that must hold every time:
// no crash, no 500 from upstream noise, no EmailOctopus call without a verified
// challenge, a normalized address, and no upstream text in the client response.

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const OCTOPUS_PREFIX = "https://api.emailoctopus.com/";
const CANARY = "CANARY-upstream-9f3c1a";
const touched = [
  "TURNSTILE_SECRET_KEY",
  "VERCEL_ENV",
  "NEXT_PUBLIC_SITE_URL",
  "EMAILOCTOPUS_API_KEY",
  "EMAILOCTOPUS_LIST_ID",
] as const;
const savedEnv = new Map<string, string | undefined>();
const originalFetch = globalThis.fetch;
const originalConsoleError = console.error;

let siteverifyReply: () => Response;
let octopusReply: () => Response;
let octopusBodies: string[];
let counter = 0;

before(() => {
  for (const name of touched) {
    savedEnv.set(name, process.env[name]);
    delete process.env[name];
  }
  process.env.TURNSTILE_SECRET_KEY = "test-secret-value";
  process.env.EMAILOCTOPUS_API_KEY = "test-octopus-key";
  process.env.EMAILOCTOPUS_LIST_ID = "test-list-id";
  console.error = () => {};
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === SITEVERIFY) {
      return siteverifyReply();
    }
    if (url.startsWith(OCTOPUS_PREFIX)) {
      octopusBodies.push(String(init?.body));
      return octopusReply();
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = originalFetch;
  console.error = originalConsoleError;
  for (const name of touched) {
    const value = savedEnv.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  octopusBodies = [];
  siteverifyReply = () => json({ success: true, hostname: "codeswhat.com" });
  octopusReply = () => json({ id: "c1" }, 201);
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// A fresh client address per request keeps the in-memory rate limit out of the way.
function nextIp() {
  counter += 1;
  return `198.18.${(counter >> 8) & 255}.${counter & 255}`;
}

function post(rawBody: string, contentType = "application/json") {
  return POST(
    new Request("https://codeswhat.com/api/subscribe", {
      method: "POST",
      headers: { "content-type": contentType, "cf-connecting-ip": nextIp() },
      body: rawBody,
    }),
  );
}

const good = { email: "someone@example.com", turnstileResponse: "XXXX.DUMMY.TOKEN.XXXX" };

async function assertClientJson(response: Response) {
  const text = await response.text();
  const body = JSON.parse(text);
  assert.equal(typeof body, "object");
  assert.ok(
    typeof body.error === "string" || typeof body.message === "string",
    `string error or message in ${text}`,
  );
  return text;
}

const printable = fc.string({
  unit: fc.integer({ min: 0x20, max: 0x7e }).map(String.fromCharCode),
});
const contentTypes = fc.oneof(
  fc.constantFrom(
    "application/json",
    "application/json; charset=utf-8",
    "APPLICATION/JSON",
    " application/json ;x=y",
    "text/plain",
    "application/x-www-form-urlencoded",
    "application/jsonx",
    "",
  ),
  printable,
);
const garbageBodies = fc.oneof(fc.string(), fc.string({ unit: "binary" }), fc.constant(""));

test("arbitrary bodies and content types never throw or return 500", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(
        fc.jsonValue().map((value) => JSON.stringify(value)),
        fc.record({ email: fc.jsonValue(), turnstileResponse: fc.jsonValue() }).map(JSON.stringify),
        garbageBodies,
      ),
      contentTypes,
      async (rawBody, contentType) => {
        const response = await post(rawBody, contentType);
        assert.notEqual(response.status, 500);
        await assertClientJson(response);
      },
    ),
    { numRuns: runs(500) },
  );
});

// Bodies JSON.stringify can't produce, sent with a valid content type.
test("prototype-key and deeply odd JSON bodies are handled", async () => {
  for (const raw of [
    '{"__proto__":{"email":"a@example.com"}}',
    '{"email":"a@example.com","__proto__":null,"turnstileResponse":"x"}',
    '{"constructor":{"prototype":{}},"email":{"toString":1}}',
    "[]",
    "null",
    "0",
    '"str"',
    "{",
  ]) {
    const response = await post(raw);
    assert.notEqual(response.status, 500, raw);
    await assertClientJson(response);
  }
});

test("EmailOctopus is never called unless siteverify answered 2xx with success === true", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(
        fc.jsonValue(),
        fc.record({ success: fc.jsonValue(), hostname: fc.jsonValue() }),
        fc.record({ success: fc.constantFrom(true, false, "true", 1, null) }),
        fc.constant({ success: true }),
        fc.constant('{"success":true}'),
      ),
      fc.oneof(fc.constant("raw"), fc.constant("json")),
      fc.constantFrom(200, 200, 201, 202, 299, 300, 400, 403, 429, 500, 502, 503, 599),
      async (reply, kind, status) => {
        octopusBodies = [];
        const raw = typeof reply === "string" ? reply : "<html>nope";
        const sent = kind === "raw" ? raw : JSON.stringify(reply);
        siteverifyReply = () => new Response(sent, { status });
        const response = await post(JSON.stringify(good));
        assert.notEqual(response.status, 500);
        await assertClientJson(response);
        // Judge the bytes sent, since a raw string can happen to be valid JSON.
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(sent);
        } catch {}
        const passed =
          status >= 200 &&
          status < 300 &&
          parsed !== null &&
          typeof parsed === "object" &&
          (parsed as { success?: unknown }).success === true;
        assert.equal(octopusBodies.length > 0, passed, JSON.stringify({ reply, kind, status }));
      },
    ),
    { numRuns: runs(500) },
  );
});

test("a forwarded address is trimmed, lowercase, at most 254 chars, one @, and pending", async () => {
  const padding = fc.constantFrom("", " ", "\t", "\n", "  ", " ", "﻿");
  const candidates = fc.oneof(
    fc.emailAddress(),
    fc.string({ minLength: 1, maxLength: 300 }),
    fc
      .tuple(
        fc.string({ minLength: 1, maxLength: 150 }),
        fc.string({ minLength: 1, maxLength: 150 }),
      )
      .map(([local, domain]) => `${local}@${domain}`),
    fc.integer({ min: 240, max: 270 }).map((n) => `${"A".repeat(n - 12)}@Example.COM`),
  );
  let forwarded = 0;
  await fc.assert(
    fc.asyncProperty(candidates, padding, padding, async (email, left, right) => {
      octopusBodies = [];
      const response = await post(
        JSON.stringify({ email: `${left}${email}${right}`, turnstileResponse: "x" }),
      );
      assert.notEqual(response.status, 500);
      await assertClientJson(response);
      for (const raw of octopusBodies) {
        forwarded += 1;
        const sent = JSON.parse(raw);
        assert.equal(sent.status, "pending");
        const address: string = sent.email_address;
        assert.equal(address, address.trim());
        assert.equal(address, address.toLowerCase());
        assert.ok(address.length <= 254, `length ${address.length}`);
        assert.equal(address.split("@").length, 2, address);
      }
    }),
    { numRuns: runs(1000) },
  );
  assert.ok(forwarded > 0, "the generator reached EmailOctopus at least once");
});

function duplicateByTitle(data: unknown) {
  return (
    data !== null &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    typeof (data as { title?: unknown }).title === "string" &&
    (data as { title: string }).title.includes("already exists")
  );
}

test("EmailOctopus error bodies map by status, never 500, and never reach the client", async () => {
  const errorBodies = fc.oneof(
    fc.jsonValue().map((value) => JSON.stringify(value)),
    fc
      .record({ title: fc.jsonValue(), detail: fc.constant(CANARY) })
      .map((value) => JSON.stringify(value)),
    fc
      .record({
        title: fc.constantFrom("Contact already exists", "already exists", "X already exists Y"),
        detail: fc.constant(CANARY),
      })
      .map((value) => JSON.stringify(value)),
    fc.constant(`<html>${CANARY}</html>`),
    fc.constant(""),
    fc.string().map((value) => `${value}${CANARY}`),
  );
  const statuses = fc.oneof(
    fc.constantFrom(400, 401, 403, 404, 409, 422, 429, 500, 502, 503),
    fc.integer({ min: 400, max: 599 }),
  );
  await fc.assert(
    fc.asyncProperty(errorBodies, statuses, async (body, status) => {
      octopusReply = () => new Response(body, { status });
      const response = await post(JSON.stringify(good));
      const text = await assertClientJson(response);
      assert.equal(text.includes(CANARY), false, "no upstream text reaches the client");
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(body);
      } catch {}
      if (status === 409 || duplicateByTitle(parsed)) {
        assert.equal(response.status, 200, `${status} ${body}`);
        const reply = JSON.parse(text);
        assert.equal(reply.duplicate, true);
        assert.equal(typeof reply.message, "string");
        assert.deepEqual(Object.keys(reply).sort(), ["duplicate", "message"]);
      } else {
        const unavailable = status >= 500 || [401, 403, 404, 429].includes(status);
        assert.equal(response.status, unavailable ? 503 : 502, `${status} ${body}`);
      }
    }),
    { numRuns: runs(1000) },
  );
});

test("a non-string title is never read as a duplicate", async () => {
  for (const title of [["already exists"], { includes: 1 }, 7, true, ["x", "already exists"]]) {
    octopusReply = () => json({ title, detail: CANARY }, 400);
    const response = await post(JSON.stringify(good));
    assert.equal(response.status, 502, JSON.stringify(title));
    assert.deepEqual(await response.json(), { error: "Failed to subscribe. Please try again." });
  }
});
