import assert from "node:assert/strict";
import { test } from "node:test";

let copies = 0;
// The module keeps its queue in module state, so each test gets a fresh copy.
async function fresh() {
  copies += 1;
  const analytics: typeof import("../lib/analytics.ts") = await import(
    `../lib/analytics.ts?copy=${copies}`
  );
  const sent: { event: string; properties: Record<string, string>; timestamp?: Date }[] = [];
  const client = {
    capture: (event: string, properties: Record<string, string>, options?: { timestamp: Date }) =>
      sent.push({ event, properties, timestamp: options?.timestamp }),
  };
  return { ...analytics, client, sent };
}

const visit = (pathname: string) => {
  (globalThis as { window?: unknown }).window = { location: { pathname } };
};
visit("/");

test("nothing is held until the queue opens", async () => {
  const { capture, connect, client, sent } = await fresh();
  capture("early", {});
  connect(client);
  assert.deepEqual(sent, []);
});

test("held events go out once, and later ones go straight to the SDK", async () => {
  const { capture, connect, openQueue, client, sent } = await fresh();
  openQueue();
  capture("held", {});
  connect(client);
  capture("live", {});
  assert.deepEqual(
    sent.map(({ event, timestamp }) => [event, timestamp instanceof Date]),
    [
      ["held", true],
      ["live", false],
    ],
  );
});

test("closing the queue drops what was held and stops holding more", async () => {
  const { capture, closeQueue, connect, openQueue, client, sent } = await fresh();
  openQueue();
  capture("held", {});
  closeQueue();
  capture("after", {});
  connect(client);
  assert.deepEqual(sent, []);
});

test("the queue stops at 50 events", async () => {
  const { capture, connect, openQueue, client, sent } = await fresh();
  openQueue();
  for (let i = 0; i < 60; i += 1) capture(`event ${i}`, {});
  connect(client);
  assert.equal(sent.length, 50);
  assert.equal(sent[49].event, "event 49");
});

test("a held event keeps the page it happened on, unless it names one", async () => {
  const { capture, connect, openQueue, client, sent } = await fresh();
  openQueue();
  visit("/support");
  capture("cta activated", { cta_id: "sponsors_github" });
  capture("$pageview", { path: "/projects/drydock" });
  visit("/");
  connect(client);
  assert.deepEqual(
    sent.map(({ properties }) => properties),
    [{ path: "/support", cta_id: "sponsors_github" }, { path: "/projects/drydock" }],
  );
});
