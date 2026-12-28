import assert from "node:assert/strict";

test("referring hostnames survive the envelope without URLs or campaign data", () => {
  const accepted = ["github.com", "news.ycombinator.com", "$direct", "SEARCH.Example"];
  const rejected = [
    undefined,
    null,
    42,
    "",
    "https://search.example/private?email=me@example.com",
    "//search.example",
    "search.example/path",
    "search.example?x=1",
    "me@example.com",
    "search.example:443",
    "search.example\n",
    "-bad.example",
    "bad-.example",
    `${"a".repeat(64)}.example`,
  ];
  for (const event of ["$pageview", "$pageleave", "$web_vitals"]) {
    for (const value of [...accepted, ...rejected]) {
      const result = sanitizeEvent({
        event,
        properties: {
          token: "phc_referrer_fixture",
          $cookieless_mode: true,
          $process_person_profile: false,
          $raw_user_agent: "Mozilla/5.0 (Referrer Fixture)",
          $host: "codeswhat.com",
          path: "/",
          $web_vitals_LCP_value: 100,
          $referring_domain: value,
          $referrer: "https://search.example/private?email=me@example.com",
          utm_source: "me@example.com",
        },
      });
      assert.ok(result);
      assert.equal(
        result.properties.$referring_domain,
        accepted.includes(value as string) ? (value as string).toLowerCase() : undefined,
        `${event}: ${JSON.stringify(value)}`,
      );
      assert.equal("$referrer" in result.properties, false);
      assert.equal("utm_source" in result.properties, false);
    }
  }
});

import { createRequire } from "node:module";
import { type TestContext, test } from "node:test";
import {
  ALLOWED_CTA_IDS,
  ALLOWED_ROUTES,
  browserRequestsNoTracking,
  classifyClientErrorName,
  getPostHogConfig,
  POSTHOG_API_HOST,
  POSTHOG_UI_HOST,
  sanitizeEvent,
  sanitizeRoute,
} from "../lib/posthog-privacy.ts";

const require = createRequire(import.meta.url);
const { PostHog } = require("posthog-js") as typeof import("posthog-js");

function createSdkCapture(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let observed: unknown;
  const client = new PostHog();
  client.init("phc_public-token_123", {
    api_host: "http://127.0.0.1:1",
    persistence: "memory",
    autocapture: false,
    capture_pageview: false,
    disable_session_recording: true,
    advanced_disable_flags: true,
    before_send: [
      (event) => sanitizeEvent(event) as typeof event | null,
      (event) => {
        observed = event;
        return null;
      },
    ],
  });
  t.after(() => client.shutdown());
  return (input: {
    event: string;
    properties: Record<string, unknown>;
    timestamp?: Date;
    $set?: Record<string, unknown>;
    $set_once?: Record<string, unknown>;
  }) => {
    observed = undefined;
    client.capture(input.event, input.properties, {
      timestamp: input.timestamp,
      $set: input.$set,
      $set_once: input.$set_once,
    });
    return observed as ReturnType<typeof sanitizeEvent> | undefined;
  };
}

// posthog-js attaches these to every envelope by default (PostHog/posthog-js
// packages/browser-common/src/utils/event-utils.ts, getEventProperties()).
// sanitizeEvent must forward them: PostHog's cookieless server-hash
// ingestion step reads them straight off event.properties and drops the
// event with a cookieless_missing_user_agent / cookieless_missing_host
// ingestion warning if either is absent (PostHog/posthog
// nodejs/src/ingestion/common/cookieless/cookieless-manager.ts,
// getProperties() + doBatchInner()).
const COOKIELESS_HASH_PROPERTIES = {
  $raw_user_agent: "Mozilla/5.0 (Test Runner)",
  $host: "codeswhat.com",
};

test("route sanitization only returns the finite public route manifest", () => {
  assert.deepEqual(ALLOWED_ROUTES, [
    "/",
    "/support",
    "/projects/sockguard",
    "/projects/drydock",
    "/projects/portwing",
    "/projects/portkey-admin-mcp",
    "/projects/mouthtype",
    "/projects/idlescreen",
    "/projects/careerrat",
    "/projects/systema-machinae",
    "/projects/dilated",
    "/projects/conga-crawler",
    "/projects/claudeline",
  ]);
  assert.equal(sanitizeRoute("/?utm_source=secret#private"), "/");
  assert.equal(sanitizeRoute("/"), "/");
  assert.equal(sanitizeRoute("/not-a-route?token=secret"), "/_other");
  assert.equal(sanitizeRoute("https://codeswhat.com/?secret=1"), "/_other");
  assert.equal(
    getPostHogConfig({
      NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: "phc_public-token_123",
      NEXT_PUBLIC_POSTHOG_HOST: "https://e.codeswhat.com",
      NEXT_PUBLIC_POSTHOG_UI_HOST: "https://us.posthog.com",
    })?.apiHost,
    "https://e.codeswhat.com",
  );
  assert.equal(getPostHogConfig({ NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: "phc_partial" }), null);
});

test("pageview events keep only the sanitized pathname", () => {
  assert.deepEqual(
    sanitizeEvent({
      event: "$pageview",
      properties: {
        path: "/?secret=1#fragment",
        $current_url: "https://codeswhat.com/?secret=1#fragment",
        token: "phc_public-token_123",
        distinct_id: "$posthog_cookieless",
        $cookieless_mode: true,
        $process_person_profile: false,
        ...COOKIELESS_HASH_PROPERTIES,
      },
    }),
    {
      event: "$pageview",
      properties: {
        token: "phc_public-token_123",
        distinct_id: "$posthog_cookieless",
        $cookieless_mode: true,
        $process_person_profile: false,
        schema_version: 1,
        site: "codeswhat",
        surface: "marketing",
        path: "/",
        $current_url: "https://codeswhat.com/",
        $pathname: "/",
        ...COOKIELESS_HASH_PROPERTIES,
      },
    },
  );
});

test("pageleave events mirror the pageview contract", () => {
  // posthog-js emits $pageleave itself once capture_pageleave is true, so it
  // reaches sanitizeEvent carrying PostHog's own automatic properties
  // ($pathname among them) rather than the hand-built "path" property that
  // capturePageview() passes for $pageview. sanitizeEvent has to rebuild it
  // from the same allowlist; before that branch existed it fell through to
  // the closing `return null` and every $pageleave was dropped silently,
  // which is why flipping capture_pageleave on its own fixes nothing.
  assert.deepEqual(
    sanitizeEvent({
      event: "$pageleave",
      properties: {
        $pathname: "/?secret=1#fragment",
        $current_url: "https://codeswhat.com/?secret=1#fragment",
        token: "phc_public-token_123",
        distinct_id: "$posthog_cookieless",
        $cookieless_mode: true,
        $process_person_profile: false,
        ...COOKIELESS_HASH_PROPERTIES,
      },
    }),
    {
      event: "$pageleave",
      properties: {
        token: "phc_public-token_123",
        distinct_id: "$posthog_cookieless",
        $cookieless_mode: true,
        $process_person_profile: false,
        schema_version: 1,
        site: "codeswhat",
        surface: "marketing",
        path: "/",
        $current_url: "https://codeswhat.com/",
        $pathname: "/",
        ...COOKIELESS_HASH_PROPERTIES,
      },
    },
  );
});

test("$pageleave requires and forwards the cookieless server-hash fields, same as $pageview", () => {
  const validProperties = {
    $pathname: "/",
    token: "phc_public-token_123",
    $cookieless_mode: true,
    $process_person_profile: false,
    ...COOKIELESS_HASH_PROPERTIES,
  };

  const result = sanitizeEvent({ event: "$pageleave", properties: validProperties });
  assert.ok(result);
  assert.equal(result.properties.$raw_user_agent, COOKIELESS_HASH_PROPERTIES.$raw_user_agent);
  assert.equal(result.properties.$host, COOKIELESS_HASH_PROPERTIES.$host);

  for (const missingKey of Object.keys(COOKIELESS_HASH_PROPERTIES)) {
    const withoutField = { ...validProperties };
    delete withoutField[missingKey as keyof typeof withoutField];
    assert.equal(
      sanitizeEvent({ event: "$pageleave", properties: withoutField }),
      null,
      `sanitizeEvent must drop $pageleave events missing ${missingKey}`,
    );
  }
});

test("$pathname never diverges from the allowlisted path", () => {
  // $pathname exists so PostHog's Web analytics Page / Entry page / Exit
  // page tables resolve at all; those tables read $pathname and nothing
  // else. It must stay bound to the sanitized `path`: if it ever carried the
  // raw pathname instead, every unlisted route would leak into the
  // analytics project past ALLOWED_ROUTES.
  for (const rawPath of ["/", "/about", "/pricing?secret=1#fragment", "//evil.example/"]) {
    for (const event of ["$pageview", "$pageleave"] as const) {
      const result = sanitizeEvent({
        event,
        properties: {
          path: rawPath,
          token: "phc_public-token_123",
          $cookieless_mode: true,
          $process_person_profile: false,
          ...COOKIELESS_HASH_PROPERTIES,
        },
      });
      assert.ok(result, `sanitizeEvent should accept ${event} for ${rawPath}`);
      assert.equal(result.properties.$pathname, result.properties.path);
      assert.equal(
        String(result.properties.$pathname).includes("secret"),
        false,
        `unlisted route leaked into $pathname for ${rawPath}`,
      );
    }
  }
});

test("project detail routes are bounded to known slugs", () => {
  assert.equal(sanitizeRoute("/projects/drydock"), "/projects/drydock");
  assert.equal(sanitizeRoute("/projects/drydock?utm_source=x#top"), "/projects/drydock");
  assert.equal(sanitizeRoute("/projects/systema-machinae"), "/projects/systema-machinae");
  for (const rawPath of [
    "/projects",
    "/projects/",
    "/projects/unknown",
    "/projects/drydock/",
    "/projects/drydock/extra",
    "/projects/DRYDOCK",
    "/projects/drydock%2Fx",
    "/projects/../support-secret",
    "https://codeswhat.com/projects/drydock",
    "//evil.example/projects/drydock",
  ]) {
    assert.equal(sanitizeRoute(rawPath), "/_other", rawPath);
  }
  const pageview = sanitizeEvent({
    event: "$pageview",
    properties: { ...ENVELOPE, path: "/projects/careerrat?secret=1" },
  });
  assert.ok(pageview);
  assert.equal(pageview.properties.path, "/projects/careerrat");
  assert.equal(pageview.properties.$pathname, "/projects/careerrat");
  assert.equal(pageview.properties.$current_url, "https://codeswhat.com/projects/careerrat");
  const unknown = sanitizeEvent({
    event: "$pageview",
    properties: { ...ENVELOPE, path: "/projects/not-a-project" },
  });
  assert.ok(unknown);
  assert.equal(unknown.properties.path, "/_other");
});

test("CTA events are limited to the fixed vocabulary", () => {
  assert.deepEqual(ALLOWED_CTA_IDS, [
    "github_org",
    "sponsors_github",
    "contact_email",
    "support_systema",
    "support_monthly-5",
    "support_monthly-10",
    "support_monthly-25",
    "support_monthly-100",
    "support_once-10",
    "support_once-50",
    "project_sockguard",
    "project_drydock",
    "project_portwing",
    "project_portkey-admin-mcp",
    "project_mouthtype",
    "project_idlescreen",
    "project_careerrat",
    "project_systema-machinae",
    "project_dilated",
    "project_conga-crawler",
    "project_claudeline",
  ]);
  assert.deepEqual(
    sanitizeEvent({
      event: "cta activated",
      properties: {
        token: "phc_public-token_123",
        $cookieless_mode: true,
        $process_person_profile: false,
        path: "/",
        cta_id: "github_org",
        placement: "hero",
        ...COOKIELESS_HASH_PROPERTIES,
      },
    }),
    {
      event: "cta activated",
      properties: {
        token: "phc_public-token_123",
        $cookieless_mode: true,
        $process_person_profile: false,
        schema_version: 1,
        site: "codeswhat",
        surface: "marketing",
        path: "/",
        cta_id: "github_org",
        placement: "hero",
        ...COOKIELESS_HASH_PROPERTIES,
      },
    },
  );
  assert.equal(
    sanitizeEvent({
      event: "cta activated",
      properties: { cta_id: "email_signup", placement: "hero" },
    }),
    null,
  );
});

test("web vitals events keep only metric data", () => {
  assert.deepEqual(
    sanitizeEvent({
      event: "$web_vitals",
      properties: {
        token: "phc_public-token_123",
        $cookieless_mode: true,
        $process_person_profile: false,
        path: "/?private=1",
        $web_vitals_LCP_value: 123.4,
        $web_vitals_CLS_value: -1,
        $web_vitals_LCP_event: { attribution: "private" },
        rating: "good",
        $current_url: "https://codeswhat.com/?private=1",
        ...COOKIELESS_HASH_PROPERTIES,
      },
    }),
    {
      event: "$web_vitals",
      properties: {
        token: "phc_public-token_123",
        $cookieless_mode: true,
        $process_person_profile: false,
        schema_version: 1,
        site: "codeswhat",
        surface: "marketing",
        path: "/",
        $pathname: "/",
        $web_vitals_LCP_value: 123.4,
        ...COOKIELESS_HASH_PROPERTIES,
      },
    },
  );
  assert.equal(
    sanitizeEvent({
      event: "$web_vitals",
      properties: {
        token: "phc_public-token_123",
        $cookieless_mode: true,
        $process_person_profile: false,
        path: "/",
        metric_name: "LCP",
        value: 123.4,
      },
    }),
    null,
  );
});

test("unknown events fail closed", () => {
  assert.equal(sanitizeEvent({ event: "$identify", properties: {} }), null);
});

test("the public PostHog capture pipeline keeps the required cookieless envelope", (t) => {
  const timestamp = new Date("2026-08-14T12:00:00.000Z");
  const input = {
    timestamp,
    event: "$pageview",
    properties: {
      token: "phc_public-token_123",
      distinct_id: "$posthog_cookieless",
      $cookieless_mode: true,
      $process_person_profile: false,
      path: "/?secret=1#fragment",
      $set: { email: "private@example.com" },
      $set_once: { referrer: "private" },
      ...COOKIELESS_HASH_PROPERTIES,
    },
    $set: { email: "private@example.com" },
    $set_once: { referrer: "private" },
  };

  const capture = createSdkCapture(t);
  const result = capture(input);
  assert.ok(result);
  assert.match(result.uuid ?? "", /^[0-9a-f-]{36}$/);
  assert.deepEqual(result, {
    uuid: result.uuid,
    timestamp,
    event: "$pageview",
    properties: {
      token: "phc_public-token_123",
      distinct_id: "$posthog_cookieless",
      $cookieless_mode: true,
      $process_person_profile: false,
      $referring_domain: "$direct",
      schema_version: 1,
      site: "codeswhat",
      surface: "marketing",
      path: "/",
      $current_url: "https://codeswhat.com/",
      $pathname: "/",
      ...COOKIELESS_HASH_PROPERTIES,
    },
  });
});

test("sanitizeEvent requires and forwards the cookieless server-hash fields", () => {
  const validProperties = {
    token: "phc_public-token_123",
    distinct_id: "$posthog_cookieless",
    $cookieless_mode: true,
    $process_person_profile: false,
    path: "/",
    ...COOKIELESS_HASH_PROPERTIES,
  };

  const result = sanitizeEvent({ event: "$pageview", properties: validProperties });
  assert.ok(result);
  assert.equal(result.properties.$raw_user_agent, COOKIELESS_HASH_PROPERTIES.$raw_user_agent);
  assert.equal(result.properties.$host, COOKIELESS_HASH_PROPERTIES.$host);
  assert.equal(result.properties.$ip, undefined);

  // Regression guard: if sanitizeEvent ever goes back to rebuilding
  // properties from an allowlist that forgets these two keys, cookieless
  // ingestion drops every event again with zero warning-free indication
  // beyond cookieless_missing_user_agent / cookieless_missing_host.
  for (const missingKey of Object.keys(COOKIELESS_HASH_PROPERTIES)) {
    const withoutField = { ...validProperties };
    delete withoutField[missingKey as keyof typeof withoutField];
    assert.equal(
      sanitizeEvent({ event: "$pageview", properties: withoutField }),
      null,
      `sanitizeEvent must drop events missing ${missingKey}`,
    );
  }
});

const ENVELOPE = {
  token: "phc_public-token_123",
  $cookieless_mode: true,
  $process_person_profile: false,
  path: "/",
  ...COOKIELESS_HASH_PROPERTIES,
};

test("web vitals carry a $pathname taken from the sanitized path", () => {
  const base = {
    token: "phc_public-token_123",
    $cookieless_mode: true,
    $process_person_profile: false,
    ...COOKIELESS_HASH_PROPERTIES,
  };
  const other = sanitizeEvent({
    event: "$web_vitals",
    properties: { ...base, path: "/private/page?secret=1", $web_vitals_LCP_value: 120 },
  });
  assert.ok(other);
  assert.equal(other.properties.path, "/_other");
  assert.equal(other.properties.$pathname, "/_other");

  const home = sanitizeEvent({
    event: "$web_vitals",
    properties: { ...base, path: "/", $pathname: "/ignored", $web_vitals_CLS_value: 0.1 },
  });
  assert.ok(home);
  assert.equal(home.properties.$pathname, "/");
});

test("a CTA event shaped like the browser sends it (no path property) survives the public pipeline", (t) => {
  // posthog-js never sets `path` on a cta capture; the route has to come from
  // $pathname / $current_url, which carry the real query string.
  const capture = createSdkCapture(t);
  for (const [ctaId, placement] of [
    ["github_org", "header"],
    ["project_drydock", "projects"],
  ]) {
    const result = capture({
      event: "cta activated",
      properties: {
        token: "phc_public-token_123",
        $cookieless_mode: true,
        $process_person_profile: false,
        $current_url: "https://codeswhat.com/?utm_source=github#projects",
        $pathname: "/",
        cta_id: ctaId,
        placement,
        ...COOKIELESS_HASH_PROPERTIES,
      },
    }) as { event: string; properties: Record<string, unknown> } | null;
    assert.ok(result, `${ctaId} was dropped`);
    assert.equal(result.event, "cta activated");
    assert.equal(result.properties.cta_id, ctaId);
    assert.equal(result.properties.placement, placement);
    assert.equal(result.properties.path, "/");
  }
});

test("project CTAs need a project_ id with the projects placement", () => {
  const accepted = ALLOWED_CTA_IDS.filter((id) => id.startsWith("project_"));
  assert.equal(accepted.length, 11);
  for (const ctaId of accepted) {
    assert.ok(
      sanitizeEvent({
        event: "cta activated",
        properties: { ...ENVELOPE, cta_id: ctaId, placement: "projects" },
      }),
    );
    for (const placement of ["header", "hero", "footer", "elsewhere", ""]) {
      assert.equal(
        sanitizeEvent({
          event: "cta activated",
          properties: { ...ENVELOPE, cta_id: ctaId, placement },
        }),
        null,
      );
    }
  }
  assert.equal(
    sanitizeEvent({
      event: "cta activated",
      properties: { ...ENVELOPE, cta_id: "github_org", placement: "projects" },
    }),
    null,
  );
  for (const ctaId of ["project_unknown", "project_", "project_drydock?x=1", 7, undefined]) {
    assert.equal(
      sanitizeEvent({
        event: "cta activated",
        properties: { ...ENVELOPE, cta_id: ctaId, placement: "projects" },
      }),
      null,
    );
  }
});

test("support CTAs need the support placement and only run on /support", () => {
  const supportIds = ALLOWED_CTA_IDS.filter(
    (id) => id === "sponsors_github" || id.startsWith("support_"),
  );
  assert.equal(supportIds.length, 8);
  for (const ctaId of supportIds) {
    const result = sanitizeEvent({
      event: "cta activated",
      properties: {
        ...ENVELOPE,
        path: "/support",
        cta_id: ctaId,
        placement: "support",
      },
    });
    assert.ok(result, `${ctaId} was dropped`);
    assert.equal(result.properties.cta_id, ctaId);
    assert.equal(result.properties.placement, "support");
    assert.equal(result.properties.path, "/support");
    for (const placement of ["header", "hero", "footer", "projects", ""]) {
      assert.equal(
        sanitizeEvent({
          event: "cta activated",
          properties: { ...ENVELOPE, cta_id: ctaId, placement },
        }),
        null,
        `${ctaId} accepted with ${placement}`,
      );
    }
  }
  for (const ctaId of [
    "support_",
    "support_monthly-7",
    "support_monthly-5?x=1",
    "sponsors_other",
  ]) {
    assert.equal(
      sanitizeEvent({
        event: "cta activated",
        properties: { ...ENVELOPE, cta_id: ctaId, placement: "support" },
      }),
      null,
      ctaId,
    );
  }
  assert.equal(
    sanitizeEvent({
      event: "cta activated",
      properties: { ...ENVELOPE, cta_id: "github_org", placement: "support" },
    }),
    null,
  );
  assert.equal(sanitizeRoute("/support?utm_source=x"), "/support");
});

test("the services contact CTA needs contact_email with the services placement", () => {
  const kept = sanitizeEvent({
    event: "cta activated",
    properties: { ...ENVELOPE, cta_id: "contact_email", placement: "services" },
  });
  assert.ok(kept);
  assert.equal(kept.properties.cta_id, "contact_email");
  assert.equal(kept.properties.placement, "services");
  for (const placement of ["header", "hero", "footer", "projects", "support", ""]) {
    assert.equal(
      sanitizeEvent({
        event: "cta activated",
        properties: { ...ENVELOPE, cta_id: "contact_email", placement },
      }),
      null,
      `contact_email accepted with ${placement}`,
    );
  }
  for (const ctaId of ["github_org", "sponsors_github", "project_drydock"]) {
    assert.equal(
      sanitizeEvent({
        event: "cta activated",
        properties: { ...ENVELOPE, cta_id: ctaId, placement: "services" },
      }),
      null,
      `${ctaId} accepted with services`,
    );
  }
});

test("newsletter submitted keeps only a result and a fixed error class", () => {
  const success = sanitizeEvent({
    event: "newsletter submitted",
    properties: { ...ENVELOPE, result: "success", email: "me@example.com", error_class: "network" },
  });
  assert.ok(success);
  assert.equal(success.properties.result, "success");
  assert.equal("error_class" in success.properties, false);
  assert.equal("email" in success.properties, false);

  for (const errorClass of [
    "invalid_email",
    "rate_limited",
    "unavailable",
    "verification_missing",
    "verification_failed",
    "network",
  ]) {
    const result = sanitizeEvent({
      event: "newsletter submitted",
      properties: {
        ...ENVELOPE,
        result: "error",
        error_class: errorClass,
        email: "me@example.com",
      },
    });
    assert.ok(result, errorClass);
    assert.equal(result.properties.error_class, errorClass);
    assert.equal("email" in result.properties, false);
  }

  for (const bad of [
    { result: "error" },
    { result: "error", error_class: "me@example.com" },
    { result: "error", error_class: "Failed to subscribe" },
    { result: "pending" },
    { result: "SUCCESS" },
    {},
  ]) {
    assert.equal(
      sanitizeEvent({ event: "newsletter submitted", properties: { ...ENVELOPE, ...bad } }),
      null,
      JSON.stringify(bad),
    );
  }
});

test("client error keeps only a bounded kind, an allowlisted name, and the route", () => {
  for (const kind of ["error", "unhandled_rejection"]) {
    const result = sanitizeEvent({
      event: "client error",
      properties: {
        ...ENVELOPE,
        error_kind: kind,
        error_name: "TypeError",
        message: "Cannot read properties of undefined",
        stack: "at https://codeswhat.com/_next/x.js:1:1",
        filename: "https://codeswhat.com/_next/x.js",
      },
    });
    assert.ok(result, kind);
    assert.equal(result.properties.error_kind, kind);
    assert.equal(result.properties.error_name, "TypeError");
    assert.equal(result.properties.path, "/");
    for (const leaked of ["message", "stack", "filename"]) {
      assert.equal(leaked in result.properties, false, leaked);
    }
  }
  for (const bad of [
    { error_kind: "exception", error_name: "TypeError" },
    { error_kind: "error", error_name: "CustomSecretError" },
    { error_kind: "error", error_name: "Cannot read properties of undefined" },
    { error_kind: "error" },
    { error_name: "Error" },
  ]) {
    assert.equal(
      sanitizeEvent({ event: "client error", properties: { ...ENVELOPE, ...bad } }),
      null,
      JSON.stringify(bad),
    );
  }
});

test("classifyClientErrorName only returns allowlisted constructor names", () => {
  class ChunkLoadError extends Error {
    name = "ChunkLoadError";
  }
  assert.equal(classifyClientErrorName(new TypeError("x")), "TypeError");
  assert.equal(classifyClientErrorName(new ReferenceError("x")), "ReferenceError");
  assert.equal(classifyClientErrorName(new SyntaxError("x")), "SyntaxError");
  assert.equal(classifyClientErrorName(new RangeError("x")), "RangeError");
  assert.equal(classifyClientErrorName(new ChunkLoadError("x")), "ChunkLoadError");
  assert.equal(classifyClientErrorName(new Error("x")), "Error");
  assert.equal(classifyClientErrorName(new URIError("x")), "other");
  const custom = new Error("x");
  custom.name = "me@example.com";
  assert.equal(classifyClientErrorName(custom), "other");
  for (const value of [null, undefined, "boom", 42, { name: "TypeError" }]) {
    assert.equal(classifyClientErrorName(value), "other");
  }
});

test("UTM labels pass only through the bounded vocabulary", () => {
  const forward = (utm: Record<string, unknown>, event = "$pageview") => {
    const result = sanitizeEvent({
      event,
      properties: { ...ENVELOPE, $web_vitals_LCP_value: 1, ...utm },
    });
    assert.ok(result);
    return result.properties;
  };

  for (const event of ["$pageview", "$pageleave", "$web_vitals"]) {
    const props = forward(
      { utm_source: "GitHub", utm_medium: "social", utm_campaign: "launch-2026" },
      event,
    );
    assert.equal(props.utm_source, "github");
    assert.equal(props.utm_medium, "social");
    assert.equal(props.utm_campaign, "launch-2026");
  }
  for (const source of [
    "github",
    "x",
    "bluesky",
    "linkedin",
    "reddit",
    "hackernews",
    "newsletter",
    "producthunt",
  ]) {
    assert.equal(forward({ utm_source: source }).utm_source, source);
  }
  for (const medium of ["social", "email", "referral", "community"]) {
    assert.equal(forward({ utm_medium: medium }).utm_medium, medium);
  }

  for (const bad of [
    "me@example.com",
    "user-12345",
    "github.com",
    "twitter",
    "",
    "<masked>",
    42,
    null,
  ]) {
    assert.equal("utm_source" in forward({ utm_source: bad }), false, String(bad));
    assert.equal("utm_medium" in forward({ utm_medium: bad }), false, String(bad));
  }
  for (const bad of [
    "me@example.com",
    "Has Space",
    "spring-sale",
    "customer-12345678",
    "550e8400-e29b-41d4-a716-446655440000",
    "a".repeat(40),
    "a".repeat(41),
    "under_score",
    "",
    7,
    "<masked>",
  ]) {
    assert.equal("utm_campaign" in forward({ utm_campaign: bad }), false, String(bad));
  }
  assert.equal(forward({ utm_campaign: "launch" }).utm_campaign, "launch");
  assert.equal(forward({ utm_campaign: "LAUNCH-2026" }).utm_campaign, "launch-2026");

  const props = forward({
    utm_content: "x",
    utm_term: "y",
    gclid: "abc",
    fbclid: "abc",
    msclkid: "abc",
    gad_source: "1",
    mc_cid: "abc",
  });
  for (const dropped of [
    "utm_content",
    "utm_term",
    "gclid",
    "fbclid",
    "msclkid",
    "gad_source",
    "mc_cid",
  ]) {
    assert.equal(dropped in props, false, dropped);
  }
});

test("the label for our own checks survives on page views and clicks", () => {
  for (const [event, extra] of [
    ["$pageview", {}],
    ["cta activated", { cta_id: "github_org", placement: "header" }],
  ] as const) {
    const source = (utm_source: string) => {
      const result = sanitizeEvent({ event, properties: { ...ENVELOPE, ...extra, utm_source } });
      assert.ok(result);
      return result.properties.utm_source;
    };
    for (const label of ["codeswhat-test", "CodesWhat-Test", "CODESWHAT-TEST"]) {
      assert.equal(source(label), "codeswhat-test", `${event} ${label}`);
    }
    for (const near of ["codeswhat-test2", "codeswhat", "test"]) {
      assert.equal(source(near), undefined, `${event} ${near}`);
    }
  }
});

test("the public PostHog pipeline stops events rejected by before_send", (t) => {
  const capture = createSdkCapture(t);
  assert.equal(capture({ event: "private fixture", properties: ENVELOPE }), undefined);
});

test("browser opt-out signals are detected", () => {
  assert.equal(browserRequestsNoTracking({ doNotTrack: "1" }), true);
  assert.equal(browserRequestsNoTracking({ doNotTrack: "yes" }), true);
  assert.equal(browserRequestsNoTracking({ doNotTrack: "YES" }), true);
  assert.equal(browserRequestsNoTracking({ msDoNotTrack: "1" }), true);
  assert.equal(browserRequestsNoTracking({}, { doNotTrack: "1" }), true);
  assert.equal(browserRequestsNoTracking({}, { doNotTrack: true }), true);
  assert.equal(browserRequestsNoTracking({ globalPrivacyControl: true }), true);
  assert.equal(browserRequestsNoTracking({ globalPrivacyControl: "1" }), true);
  assert.equal(browserRequestsNoTracking({ globalPrivacyControl: "true" }), true);
});

test("browsers without an opt-out signal are not flagged", () => {
  for (const value of ["0", "unspecified", "no", "", null, undefined, 0, false]) {
    assert.equal(browserRequestsNoTracking({ doNotTrack: value }), false, String(value));
    assert.equal(browserRequestsNoTracking({}, { doNotTrack: value }), false, String(value));
  }
  assert.equal(browserRequestsNoTracking({ globalPrivacyControl: false }), false);
  assert.equal(browserRequestsNoTracking({ globalPrivacyControl: "false" }), false);
  assert.equal(browserRequestsNoTracking({}), false);
  assert.equal(browserRequestsNoTracking(undefined), false);
  assert.equal(browserRequestsNoTracking(null, null), false);
  assert.equal(browserRequestsNoTracking("navigator", 42), false);
});

test("a throwing signal getter counts as no signal unless another says yes", () => {
  const throwing = {
    get doNotTrack(): string {
      throw new Error("blocked");
    },
  };
  assert.equal(browserRequestsNoTracking(throwing), false);
  assert.equal(browserRequestsNoTracking(throwing, throwing), false);
  assert.equal(browserRequestsNoTracking(throwing, { doNotTrack: "1" }), true);
  const gpc = Object.defineProperties(
    {},
    {
      doNotTrack: {
        get() {
          throw new Error("blocked");
        },
      },
      globalPrivacyControl: { value: true },
    },
  );
  assert.equal(browserRequestsNoTracking(gpc), true);
});

test("getPostHogConfig only accepts a well-formed token with both production hosts", () => {
  const good = {
    NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: "phc_public-token_123",
    NEXT_PUBLIC_POSTHOG_HOST: POSTHOG_API_HOST,
    NEXT_PUBLIC_POSTHOG_UI_HOST: POSTHOG_UI_HOST,
  };
  assert.deepEqual(getPostHogConfig(good), {
    token: "phc_public-token_123",
    apiHost: POSTHOG_API_HOST,
    uiHost: POSTHOG_UI_HOST,
  });
  for (const token of ["phc_bad token", "phc_trailing!", "xphc_abc", "phc_", "", undefined]) {
    assert.equal(
      getPostHogConfig({ ...good, NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: token }),
      null,
      String(token),
    );
  }
  // A one-element array stringifies to a valid token but is not a string.
  assert.equal(
    getPostHogConfig({
      ...good,
      NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: ["phc_public-token_123"] as unknown as string,
    }),
    null,
  );
  assert.equal(
    getPostHogConfig({ ...good, NEXT_PUBLIC_POSTHOG_HOST: "https://evil.example" }),
    null,
  );
  assert.equal(getPostHogConfig({ ...good, NEXT_PUBLIC_POSTHOG_HOST: undefined }), null);
  assert.equal(
    getPostHogConfig({ ...good, NEXT_PUBLIC_POSTHOG_UI_HOST: "https://evil.example" }),
    null,
  );
  assert.equal(getPostHogConfig({ ...good, NEXT_PUBLIC_POSTHOG_UI_HOST: undefined }), null);
});

test("sanitizeEvent drops envelopes whose token, mode or cookieless fields are wrong", () => {
  const rejected: Record<string, unknown>[] = [
    { token: "phc_trailing!" },
    { token: "xphc_abc" },
    { token: ["phc_public-token_123"] },
    { $cookieless_mode: false },
    { $cookieless_mode: "true" },
    { $process_person_profile: true },
    { $process_person_profile: undefined },
    { $raw_user_agent: "" },
    { $host: "" },
  ];
  for (const override of rejected) {
    assert.equal(
      sanitizeEvent({ event: "$pageview", properties: { ...ENVELOPE, ...override } }),
      null,
      JSON.stringify(override),
    );
  }
  assert.ok(sanitizeEvent({ event: "$pageview", properties: ENVELOPE }));
});

test("sanitizeEvent rejects non-object input and null properties", () => {
  for (const input of [null, undefined, 0, "$pageview", { event: 1, properties: ENVELOPE }]) {
    assert.equal(sanitizeEvent(input), null, String(input));
  }
  assert.equal(sanitizeEvent({ event: "$pageview", properties: null }), null);
  assert.equal(sanitizeEvent({ event: "$pageview" }), null);
  // Only plain objects: a function carrying the same fields is still rejected.
  const fn = Object.assign(() => {}, { event: "$pageview", properties: ENVELOPE });
  assert.equal(sanitizeEvent(fn), null);
  const fnProperties = Object.assign(() => {}, ENVELOPE);
  assert.equal(sanitizeEvent({ event: "$pageview", properties: fnProperties }), null);
});

test("the path comes from path, then $pathname, then the URL in $current_url", () => {
  const { path: _path, ...base } = ENVELOPE;
  const pathOf = (extra: Record<string, unknown>) =>
    sanitizeEvent({ event: "$pageview", properties: { ...base, ...extra } })?.properties.path;
  assert.equal(
    pathOf({ path: "/support", $pathname: "/", $current_url: "https://x.test/" }),
    "/support",
  );
  assert.equal(pathOf({ $pathname: "/support", $current_url: "https://x.test/" }), "/support");
  assert.equal(pathOf({ $current_url: "https://codeswhat.com/support?a=1#b" }), "/support");
  assert.equal(pathOf({ $current_url: "https://codeswhat.com/projects/not-a-slug" }), "/_other");
  assert.equal(pathOf({ $current_url: "not a url" }), "/_other");
  assert.equal(pathOf({ $current_url: 42 }), "/_other");
  // A non-string isn't stringified into a URL, even one that would parse.
  assert.equal(pathOf({ $current_url: ["https://codeswhat.com/support"] }), "/_other");
  assert.equal(pathOf({}), "/_other");
});

test("sanitizeRoute reads only the part before the query or fragment", () => {
  assert.equal(sanitizeRoute("?tab=1"), "/");
  assert.equal(sanitizeRoute("#top"), "/");
  assert.equal(sanitizeRoute("/support?next=https://evil.example:8080/x"), "/support");
  assert.equal(sanitizeRoute("/support#a:b"), "/support");
  assert.equal(sanitizeRoute("https://codeswhat.com/support"), "/_other");
  assert.equal(sanitizeRoute("//codeswhat.com/support"), "/_other");
});

test("referring domains are bounded to 253 characters and accept one-letter labels", () => {
  const label = "a".repeat(63);
  const longest = `${label}.${label}.${label}.${"b".repeat(61)}`;
  assert.equal(longest.length, 253);
  const tooLong = `${longest}b`;
  const referrerOf = (value: string) =>
    sanitizeEvent({
      event: "$pageview",
      properties: { ...ENVELOPE, $referring_domain: value },
    })?.properties.$referring_domain;
  assert.equal(referrerOf(longest), longest);
  assert.equal(referrerOf(tooLong), undefined);
  assert.equal(referrerOf("a.b"), "a.b");
  assert.equal(referrerOf("x.example "), undefined);
});

test("github_org CTAs are valid in the header, hero and footer only", () => {
  const ctaWith = (placement: string) =>
    sanitizeEvent({
      event: "cta activated",
      properties: { ...ENVELOPE, cta_id: "github_org", placement },
    });
  for (const placement of ["header", "hero", "footer"]) {
    assert.equal(ctaWith(placement)?.properties.placement, placement);
  }
  for (const placement of ["services", "support", "projects", ""]) {
    assert.equal(ctaWith(placement), null, placement);
  }
});

test("web vitals keep each finite non-negative metric and drop the rest", () => {
  const vitalsOf = (extra: Record<string, unknown>) =>
    sanitizeEvent({ event: "$web_vitals", properties: { ...ENVELOPE, ...extra } });
  const mixed = vitalsOf({
    $web_vitals_CLS_value: 0,
    $web_vitals_FCP_value: 12.5,
    $web_vitals_INP_value: 40,
    $web_vitals_LCP_value: -1,
  });
  assert.ok(mixed);
  assert.equal(mixed.properties.$web_vitals_CLS_value, 0);
  assert.equal(mixed.properties.$web_vitals_FCP_value, 12.5);
  assert.equal(mixed.properties.$web_vitals_INP_value, 40);
  assert.equal("$web_vitals_LCP_value" in mixed.properties, false);

  assert.equal(
    vitalsOf({
      $web_vitals_CLS_value: Number.NaN,
      $web_vitals_FCP_value: Number.POSITIVE_INFINITY,
      $web_vitals_INP_value: "40",
      $web_vitals_LCP_value: -0.5,
    }),
    null,
  );
  assert.equal(vitalsOf({}), null);
});

test("newsletter and client error events only match their own event name and shape", () => {
  const withProps = (event: string, extra: Record<string, unknown>) =>
    sanitizeEvent({ event, properties: { ...ENVELOPE, ...extra } });
  assert.equal(
    withProps("newsletter submitted", { result: "pending", error_class: "network" }),
    null,
  );
  assert.equal(withProps("newsletter submitted", { result: "error" }), null);
  assert.equal(
    withProps("some other event", { error_kind: "error", error_name: "TypeError" }),
    null,
  );
  assert.equal(
    withProps("client error", { error_kind: "error", error_name: "TypeError" })?.event,
    "client error",
  );
  assert.equal(withProps("client error", { error_kind: "error" }), null);
  assert.equal(withProps("client error", { error_name: "TypeError" }), null);
});

test("an opt-out signal is read from function-valued navigators and the GPC flag accepts 1, true and yes", () => {
  const fn = Object.assign(() => undefined, { doNotTrack: "1" });
  assert.equal(browserRequestsNoTracking(fn), true);
  assert.equal(browserRequestsNoTracking({}, fn), true);
  assert.equal(browserRequestsNoTracking({ globalPrivacyControl: "yes" }), true);
  assert.equal(browserRequestsNoTracking({ globalPrivacyControl: "1" }), true);
  assert.equal(browserRequestsNoTracking({ globalPrivacyControl: "0" }), false);
});
