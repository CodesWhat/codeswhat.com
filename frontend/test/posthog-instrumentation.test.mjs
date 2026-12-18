import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import fc from "fast-check";
import {
  ALLOWED_ROUTES,
  sanitizeEvent,
  UTM_CAMPAIGNS,
  UTM_MEDIUMS,
  UTM_SOURCES,
} from "../lib/posthog-privacy.ts";
import { runs } from "./fuzz-runs.mjs";

// Runs the real instrumentation-client.ts and real privacy helpers. Only the
// posthog-js SDK is replaced, by a recorder on globalThis.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "posthog-js/dist/module.slim") {
      return {
        // Evaluated once and cached, so delegate to whichever recorder is current.
        url: "data:text/javascript,export default { register: (...a) => globalThis.__posthogMock.register(...a), init: (...a) => globalThis.__posthogMock.init(...a), capture: (...a) => globalThis.__posthogMock.capture(...a) };",
        shortCircuit: true,
      };
    }
    if (specifier === "posthog-js/dist/extension-bundles") {
      return {
        url: "data:text/javascript,export const AnalyticsExtensions = { webVitalsAutocapture: class {} };",
        shortCircuit: true,
      };
    }
    if (specifier.startsWith("./") && !/\.[a-z]+$/u.test(specifier)) {
      // Pass ?case= on, so each load also gets its own event queue.
      const copy = specifier === "./lib/analytics" ? new URL(context.parentURL).search : "";
      return nextResolve(`${specifier}.ts${copy}`, context);
    }
    return nextResolve(specifier, context);
  },
});

let loads = 0;

// Each call evaluates a fresh copy of the module against a fake window.
// With `sdk: false` it stops before the page's load event, so the SDK isn't there yet.
async function load({
  href,
  navigator = {},
  sdk = true,
  ready = "loading",
  projectKey = "phc_testproject123",
}) {
  const captures = [];
  const timestamps = [];
  const listeners = {};
  let options;
  const registered = {};
  globalThis.__posthogMock = {
    register: (properties) => Object.assign(registered, properties),
    init: (_projectKey, initOptions) => {
      options = initOptions;
    },
    capture: (event, properties, sendOptions) => {
      captures.push({ event, properties });
      timestamps.push(sendOptions?.timestamp);
    },
  };
  globalThis.window = {
    location: new URL(href),
    navigator,
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
  };
  globalThis.document = { readyState: ready };
  process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN = projectKey;
  process.env.NEXT_PUBLIC_POSTHOG_HOST = "https://e.codeswhat.com";
  process.env.NEXT_PUBLIC_POSTHOG_UI_HOST = "https://us.posthog.com";
  loads += 1;
  const mod = await import(`../instrumentation-client.ts?case=${loads}`);
  // Fires the load event and waits for the SDK's import() and init to settle.
  const finishLoading = async () => {
    await listeners.load?.();
    return options;
  };
  if (sdk) await finishLoading();
  const initial = captures.splice(0);
  return { mod, captures, initial, listeners, options, timestamps, registered, finishLoading };
}

const pageviews = (captures) =>
  captures.filter((c) => c.event === "$pageview").map((c) => c.properties.path);

test("the initial page load is captured by its pathname", async () => {
  const { initial } = await load({ href: "https://codeswhat.com/support?x=1#y" });
  assert.deepEqual(pageviews(initial), ["/support"]);
});

test("a relative push captures its allowlisted path", async () => {
  const { mod, captures } = await load({ href: "https://codeswhat.com/" });
  mod.onRouterTransitionStart("/support?utm_source=x", "push");
  assert.deepEqual(pageviews(captures), ["/support"]);
});

test("an absolute same-origin traverse captures the right path, not /_other", async () => {
  const { mod, captures } = await load({ href: "https://codeswhat.com/support" });
  mod.onRouterTransitionStart("https://codeswhat.com/?a=1#frag", "traverse");
  assert.deepEqual(pageviews(captures), ["/"]);
});

test("a traverse is captured even when location already holds the destination", async () => {
  const { mod, captures } = await load({ href: "https://codeswhat.com/support#tiers" });
  mod.onRouterTransitionStart("https://codeswhat.com/support#tiers", "traverse");
  assert.deepEqual(pageviews(captures), ["/support"]);
});

test("a foreign origin is /_other", async () => {
  const { mod, captures } = await load({ href: "https://codeswhat.com/" });
  mod.onRouterTransitionStart("https://evil.example/support", "traverse");
  mod.onRouterTransitionStart("https://evil.example/support", "push");
  assert.deepEqual(pageviews(captures), ["/_other", "/_other"]);
});

test("a hash-only or same-page link captures nothing", async () => {
  const onSupport = await load({ href: "https://codeswhat.com/support" });
  onSupport.mod.onRouterTransitionStart("#tiers", "push");
  onSupport.mod.onRouterTransitionStart("/support#tiers", "replace");
  assert.deepEqual(onSupport.captures, []);

  const onHome = await load({ href: "https://codeswhat.com/" });
  onHome.mod.onRouterTransitionStart("/#specimens", "push");
  assert.deepEqual(onHome.captures, []);
});

test("a cross-page hash link captures the destination path", async () => {
  const { mod, captures } = await load({ href: "https://codeswhat.com/" });
  mod.onRouterTransitionStart("/support#tiers", "push");
  assert.deepEqual(pageviews(captures), ["/support"]);
});

test("a changed query on the same path still counts as a navigation", async () => {
  const { mod, captures } = await load({ href: "https://codeswhat.com/support?a=1" });
  mod.onRouterTransitionStart("/support?a=2", "push");
  assert.deepEqual(pageviews(captures), ["/support"]);
});

test("a GPC context captures nothing, including the initial view", async () => {
  const { mod, captures, initial } = await load({
    href: "https://codeswhat.com/",
    navigator: { globalPrivacyControl: true },
  });
  mod.onRouterTransitionStart("/support", "push");
  mod.onRouterTransitionStart("https://codeswhat.com/support", "traverse");
  assert.deepEqual(initial, []);
  assert.deepEqual(captures, []);
});

test("an uncaught error sends only its kind, an allowlisted name and the route", async () => {
  const { captures, listeners } = await load({ href: "https://codeswhat.com/support?email=a@b.c" });
  const secret = new TypeError("reader@example.com failed at https://codeswhat.com/?key=1");
  listeners.error({ error: secret, message: secret.message, filename: "https://x.example/a.js" });
  assert.deepEqual(captures, [
    {
      event: "client error",
      properties: { error_kind: "error", error_name: "TypeError", path: "/support" },
    },
  ]);
});

test("an unhandled rejection is labelled as one, and an unknown reason is other", async () => {
  const { captures, listeners } = await load({ href: "https://codeswhat.com/not-listed" });
  listeners.unhandledrejection({ reason: "reader@example.com" });
  listeners.unhandledrejection({
    reason: Object.assign(new Error("x"), { name: "MyPrivateError" }),
  });
  const expected = { error_kind: "unhandled_rejection", error_name: "other", path: "/_other" };
  assert.deepEqual(
    captures.map((c) => c.properties),
    [expected, expected],
  );
});

test("one page load reports at most five errors, counting both kinds", async () => {
  const { captures, listeners } = await load({ href: "https://codeswhat.com/" });
  for (let i = 0; i < 4; i += 1) {
    listeners.error({ error: new Error("x") });
    listeners.unhandledrejection({ reason: new Error("x") });
  }
  assert.equal(captures.length, 5);
});

test("before_send strips an event, and drops it once the visitor opts out mid-visit", async () => {
  const navigator = {};
  const { options } = await load({ href: "https://codeswhat.com/", navigator });
  const event = () => ({
    event: "$pageview",
    properties: {
      // What posthog-js attaches to every cookieless event.
      token: "phc_testproject123",
      $cookieless_mode: true,
      $process_person_profile: false,
      $raw_user_agent: "Mozilla/5.0",
      $host: "codeswhat.com",
      path: "/support",
      $ip: "192.0.2.1",
      email: "reader@example.com",
    },
  });
  const sent = options.before_send(event());
  assert.equal(sent.event, "$pageview");
  assert.equal(sent.properties.path, "/support");
  assert.equal("email" in sent.properties, false);
  assert.equal("$ip" in sent.properties, false);
  assert.equal(options.before_send({ ...event(), event: "unknown event" }), null);

  navigator.globalPrivacyControl = true;
  assert.equal(options.before_send(event()), null);
});

test("a visitor who opted out gets no SDK and no error listeners", async () => {
  const { options, listeners } = await load({
    href: "https://codeswhat.com/",
    navigator: { globalPrivacyControl: true },
  });
  assert.equal(options, undefined);
  assert.deepEqual(listeners, {});
});

test("a destination that can't be parsed is recorded as /_other", async () => {
  const { mod, captures } = await load({ href: "https://codeswhat.com/" });
  mod.onRouterTransitionStart("https://[", "push");
  assert.deepEqual(pageviews(captures), ["/_other"]);
});

test("events from before the SDK loads are sent in order with the time they happened", async () => {
  const { mod, captures, initial, timestamps, listeners, finishLoading } = await load({
    href: "https://codeswhat.com/",
    sdk: false,
  });
  mod.onRouterTransitionStart("/support", "push");
  listeners.error({ error: new TypeError("x") });
  assert.deepEqual([...initial, ...captures], []);

  const before = Date.now();
  await finishLoading();
  assert.deepEqual(
    captures.map((c) => c.event),
    ["$pageview", "$pageview", "client error"],
  );
  assert.deepEqual(pageviews(captures), ["/", "/support"]);
  for (const timestamp of timestamps) assert.ok(timestamp.getTime() <= before);
});

test("opting out while the page loads sends nothing and never starts the SDK", async () => {
  const navigator = {};
  const { mod, captures, finishLoading } = await load({
    href: "https://codeswhat.com/",
    navigator,
    sdk: false,
  });
  navigator.globalPrivacyControl = true;
  assert.equal(await finishLoading(), undefined);
  mod.onRouterTransitionStart("/support", "push");
  assert.deepEqual(captures, []);
});

test("an SDK that fails to start is swallowed and nothing is held", async () => {
  const { mod, captures, finishLoading } = await load({
    href: "https://codeswhat.com/",
    sdk: false,
  });
  globalThis.__posthogMock.init = () => {
    throw new Error("blocked");
  };
  await finishLoading();
  mod.onRouterTransitionStart("/support", "push");
  assert.deepEqual(captures, []);
});

test("a failed or opted-out start drops the held events instead of keeping them", async () => {
  for (const fail of ["init throws", "opted out"]) {
    const navigator = {};
    const { mod, finishLoading } = await load({
      href: "https://codeswhat.com/",
      navigator,
      sdk: false,
    });
    // The same queue copy this load's instrumentation-client imported.
    const analytics = await import(`../lib/analytics.ts?case=${loads}`);
    if (fail === "init throws") {
      globalThis.__posthogMock.init = () => {
        throw new Error("blocked");
      };
    } else {
      navigator.globalPrivacyControl = true;
    }
    await finishLoading();
    mod.onRouterTransitionStart("/support", "push");
    // Had the queue stayed open, connecting a client now would flush the held "/" pageview.
    const flushed = [];
    analytics.connect({ capture: (event) => flushed.push(event) });
    assert.deepEqual(flushed, [], fail);
  }
});

test("the SDK starts with exactly the reviewed privacy settings", async () => {
  const { options } = await load({ href: "https://codeswhat.com/" });
  const { before_send, __extensionClasses, ...settings } = options;
  assert.equal(typeof before_send, "function");
  assert.deepEqual(Object.keys(__extensionClasses), ["webVitalsAutocapture"]);
  // Changing one of these changes what visitors' browsers send, so it has to be changed here too.
  assert.deepEqual(settings, {
    api_host: "https://e.codeswhat.com",
    ui_host: "https://us.posthog.com",
    capture_pageview: false,
    capture_pageleave: true,
    autocapture: false,
    rageclick: false,
    disable_session_recording: true,
    capture_heatmaps: false,
    capture_dead_clicks: false,
    capture_exceptions: false,
    disable_surveys: true,
    disable_surveys_automatic_display: true,
    disable_product_tours: true,
    disable_web_experiments: true,
    advanced_disable_flags: true,
    person_profiles: "never",
    cookieless_mode: "always",
    persistence: "memory",
    disable_persistence: true,
    respect_dnt: true,
    save_referrer: true,
    save_campaign_params: true,
    mask_personal_data_properties: true,
    disable_capture_url_hashes: true,
    disable_scroll_properties: true,
    mask_all_element_attributes: true,
    mask_all_text: true,
    capture_performance: {
      network_timing: false,
      web_vitals: true,
      web_vitals_allowed_metrics: ["CLS", "FCP", "INP", "LCP"],
      web_vitals_attribution: false,
    },
  });
});

test("a page that has already loaded starts the SDK without waiting for the load event", async () => {
  const { captures, initial, listeners } = await load({
    href: "https://codeswhat.com/support",
    ready: "complete",
  });
  assert.equal(listeners.load, undefined);
  for (let i = 0; i < 100 && initial.length + captures.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.deepEqual(pageviews([...initial, ...captures]), ["/support"]);
});

test("without PostHog settings nothing is listened for, started or captured", async () => {
  const { mod, captures, initial, listeners, options } = await load({
    href: "https://codeswhat.com/",
    projectKey: "",
  });
  mod.onRouterTransitionStart("/support", "push");
  assert.equal(options, undefined);
  assert.deepEqual(listeners, {});
  assert.deepEqual([...initial, ...captures], []);
});

test("the landing page's campaign labels survive a navigation before the SDK loads", async () => {
  const { registered, finishLoading } = await load({
    href: "https://codeswhat.com/?utm_source=github&utm_medium=social&utm_campaign=launch&gclid=1&email=a@b.c",
    sdk: false,
  });
  window.location = new URL("https://codeswhat.com/support");
  await finishLoading();
  assert.deepEqual(registered, {
    utm_source: "github",
    utm_medium: "social",
    utm_campaign: "launch",
  });
});

const LABELS = ["utm_source", "utm_medium", "utm_campaign"];
const text = fc.string({ unit: "binary", maxLength: 60 });

test("whatever is in the landing address, only known campaign labels can be sent", async () => {
  const label = fc.constantFrom(...LABELS, "utm_term", "UTM_SOURCE", "gclid", "email", "__proto__");
  const value = fc.oneof(
    text,
    fc.constantFrom(
      ...UTM_SOURCES,
      ...UTM_MEDIUMS,
      ...UTM_CAMPAIGNS,
      "LAUNCH",
      "customer-12345678",
      "a@b.c",
      "",
    ),
  );
  await fc.assert(
    fc.asyncProperty(fc.array(fc.tuple(label, value), { maxLength: 8 }), async (pairs) => {
      const { registered } = await load({
        href: `https://codeswhat.com/?${new URLSearchParams(pairs)}`,
      });
      // The first one wins when a label repeats, and an empty one counts as missing.
      const expected = {};
      for (const name of LABELS) {
        const first = pairs.find(([key]) => key === name)?.[1].toWellFormed();
        if (first) expected[name] = first;
      }
      assert.deepEqual(registered, expected);

      const sent = sanitizeEvent({
        event: "$pageview",
        properties: {
          token: "phc_testproject123",
          $cookieless_mode: true,
          $process_person_profile: false,
          $raw_user_agent: "Mozilla/5.0 (Property Fixture)",
          $host: "codeswhat.com",
          path: "/",
          ...registered,
        },
        timestamp: new Date(),
        uuid: "018f3b5e-7a3c-7c3e-8a1b-2c3d4e5f6a7b",
      });
      assert.ok(sent);
      const { utm_source, utm_medium, utm_campaign } = sent.properties;
      assert.ok(utm_source === undefined || UTM_SOURCES.includes(utm_source));
      assert.ok(utm_medium === undefined || UTM_MEDIUMS.includes(utm_medium));
      assert.ok(utm_campaign === undefined || UTM_CAMPAIGNS.includes(utm_campaign));
    }),
    // Each run imports fresh copies of instrumentation-client and lib/analytics, and Node never
    // frees them (about 57 KB a run together).
    // 1000x would be 300,000 copies and runs out of heap, so this property stops at 30,000.
    { numRuns: Math.min(runs(300), 30_000) },
  );
});

test("a navigation to any address sends at most one known path", async () => {
  const routes = [...ALLOWED_ROUTES, "/_other"];
  const { mod, captures } = await load({ href: "https://codeswhat.com/support" });
  const address = fc.oneof(
    text,
    fc.webUrl({ withQueryParameters: true, withFragments: true }),
    // The same host on another scheme or port is still another site.
    fc
      .tuple(
        fc.constantFrom(
          "https://codeswhat.com",
          "http://codeswhat.com",
          "https://codeswhat.com:8443",
        ),
        fc.constantFrom(...ALLOWED_ROUTES),
      )
      .map(([origin, route]) => origin + route),
    fc.tuple(fc.constantFrom(...ALLOWED_ROUTES), text).map(([route, rest]) => `${route}${rest}`),
    fc
      .tuple(fc.constantFrom("//", "https:", "javascript:", "data:", "\\\\", "http://["), text)
      .map(([start, rest]) => start + rest),
  );
  fc.assert(
    fc.property(address, fc.constantFrom("push", "replace", "traverse", undefined), (url, type) => {
      captures.length = 0;
      mod.onRouterTransitionStart(url, type);
      assert.ok(captures.length <= 1);
      if (type === "traverse") assert.equal(captures.length, 1);
      for (const { event, properties } of captures) {
        assert.equal(event, "$pageview");
        assert.deepEqual(Object.keys(properties), ["path"]);
        assert.ok(routes.includes(properties.path), properties.path);
        const origin = URL.parse(url, "https://codeswhat.com/support")?.origin;
        if (origin !== "https://codeswhat.com") assert.equal(properties.path, "/_other");
      }
    }),
    { numRuns: runs(2000) },
  );
});
