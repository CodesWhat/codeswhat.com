import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { browserRequestsNoTracking } from "../lib/posthog-privacy.ts";
import { runs } from "./fuzz-runs.mjs";

type Sent = {
  to: number;
  event: string;
  properties: Record<string, string>;
  timestamp: number | undefined;
};

const START = Date.UTC(2026, 0, 1);
const MAX_HELD = 50;

let copies = 0;
// The module keeps its queue in module state, so each sequence gets a fresh copy.
async function fresh(): Promise<typeof import("../lib/analytics.ts")> {
  copies += 1;
  return import(`../lib/analytics.ts?property=${copies}`);
}

const properties = fc.dictionary(fc.string(), fc.string(), { maxKeys: 4 });
const captureStep = fc.record({
  call: fc.constant("capture" as const),
  event: fc.string(),
  properties: fc.oneof(
    properties,
    fc.record({ path: fc.webPath() }),
    properties.chain((rest) => fc.webPath().map((path) => ({ ...rest, path }))),
  ),
  page: fc.webPath(),
  wait: fc.nat({ max: 60_000 }),
  times: fc.oneof({ weight: 9, arbitrary: fc.constant(1) }, { weight: 1, arbitrary: fc.nat(70) }),
});
const step = fc.oneof(
  { weight: 6, arbitrary: captureStep },
  { weight: 2, arbitrary: fc.record({ call: fc.constant("openQueue" as const) }) },
  { weight: 1, arbitrary: fc.record({ call: fc.constant("closeQueue" as const) }) },
  { weight: 1, arbitrary: fc.record({ call: fc.constant("connect" as const) }) },
);

test("any sequence of calls holds, sends and drops events like the model", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const page = { pathname: "/" };
  (globalThis as { window?: unknown }).window = { location: page };

  await fc.assert(
    fc.asyncProperty(fc.array(step, { maxLength: 30, size: "max" }), async (steps) => {
      const analytics = await fresh();
      const sent: Sent[] = [];
      const expected: Sent[] = [];
      let held: Omit<Sent, "to">[] | undefined;
      let client = 0;
      let now = START;

      for (const current of steps) {
        if (current.call === "openQueue") {
          analytics.openQueue();
          held = [];
        } else if (current.call === "closeQueue") {
          analytics.closeQueue();
          held = undefined;
        } else if (current.call === "connect") {
          client += 1;
          const to = client;
          analytics.connect({
            capture: (event, properties, options) =>
              sent.push({ to, event, properties, timestamp: options?.timestamp.getTime() }),
          });
          expected.push(...(held ?? []).map((event) => ({ to, ...event })));
          held = undefined;
        } else {
          for (let i = 0; i < current.times; i += 1) {
            now += current.wait;
            t.mock.timers.setTime(now);
            page.pathname = current.page;
            analytics.capture(current.event, current.properties);
            const { event, properties } = current;
            if (client > 0) expected.push({ to: client, event, properties, timestamp: undefined });
            else if (held && held.length < MAX_HELD) {
              held.push({
                event,
                properties: { path: current.page, ...properties },
                timestamp: now,
              });
            }
          }
        }
        assert.deepEqual(sent, expected);
      }
    }),
    // Each run imports a fresh lib/analytics, and Node never frees one. 300,000 runs sit at
    // the 4 GB heap limit (run 49606186527 ran out), so this stops at 100,000.
    { numRuns: Math.min(runs(300), 100_000) },
  );
});

const text = fc.oneof(
  fc.constantFrom("1", "0", "yes", "no", "true", "false", "unspecified", "YES", "Yes", "True", ""),
  fc.string(),
);
const signal = fc.oneof(
  fc.record({ value: fc.oneof(text, fc.boolean(), fc.anything()) }),
  fc.constant("throws" as const),
  fc.constant("missing" as const),
);
type Signal = typeof signal extends fc.Arbitrary<infer T> ? T : never;

const source = (keys: string[]) =>
  fc.oneof(
    {
      weight: 5,
      arbitrary: fc.record({
        signals: fc.tuple(...keys.map(() => signal)),
        // A real navigator has these on its prototype.
        inherited: fc.boolean(),
        callable: fc.boolean(),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        primitive: fc.constantFrom(undefined, null, 0, 1, true, "1", "yes", Symbol("nav")),
      }),
    },
  );
type Source = ReturnType<typeof source> extends fc.Arbitrary<infer T> ? T : never;

function build(keys: string[], from: Source): unknown {
  if ("primitive" in from) return from.primitive;
  const holder = from.callable ? () => {} : {};
  from.signals.forEach((entry, i) => {
    if (entry === "missing") return;
    Object.defineProperty(holder, keys[i], {
      get() {
        if (entry === "throws") throw new Error("blocked");
        return entry.value;
      },
    });
  });
  return from.inherited ? Object.create(holder) : holder;
}

const says = (entry: Signal, words: string[]) =>
  typeof entry === "object" &&
  (entry.value === true ||
    (typeof entry.value === "string" && words.includes(entry.value.toLowerCase())));

test("the opt-out reader never throws and honors every signal it can read", () => {
  const navigatorKeys = ["doNotTrack", "msDoNotTrack", "globalPrivacyControl"];
  const windowKeys = ["doNotTrack"];
  fc.assert(
    fc.property(source(navigatorKeys), source(windowKeys), (nav, win) => {
      const [dnt, msDnt, gpc] = "primitive" in nav ? [] : nav.signals;
      const [windowDnt] = "primitive" in win ? [] : win.signals;
      const expected =
        [dnt, msDnt, windowDnt].some((entry) => says(entry, ["1", "yes"])) ||
        says(gpc, ["1", "true", "yes"]);
      assert.equal(
        browserRequestsNoTracking(build(navigatorKeys, nav), build(windowKeys, win)),
        expected,
      );
    }),
    { numRuns: runs(1000) },
  );
});
