// Holds events until PostHog has loaded. The SDK is about a quarter of the page's script and
// nothing on screen needs it, so instrumentation-client.ts fetches it after the page loads.
// Until that file opens the queue, and for anyone who opted out it never does, events are dropped.
type Client = {
  capture: (
    event: string,
    properties: Record<string, string>,
    options?: { timestamp: Date },
  ) => unknown;
};

// Far more than a page load produces. It only stops a fault from filling memory.
const MAX_QUEUED = 50;

let queue: { event: string; properties: Record<string, string>; timestamp: Date }[] | undefined;
let client: Client | undefined;

export function openQueue() {
  queue = [];
}

/** Hands over the loaded SDK and sends what was held, each with the time it happened. */
export function connect(loaded: Client) {
  const held = queue ?? [];
  queue = undefined;
  client = loaded;
  for (const { event, properties, timestamp } of held) {
    loaded.capture(event, properties, { timestamp });
  }
}

/** Drops what was held, for when the SDK can't load or the visitor has since opted out. */
export function closeQueue() {
  queue = undefined;
}

export function capture(event: string, properties: Record<string, string>) {
  if (client) client.capture(event, properties);
  else if (queue && queue.length < MAX_QUEUED) {
    // The visitor may be on another page by the time this is sent, so keep the one it's from.
    const path = window.location.pathname;
    queue.push({ event, properties: { path, ...properties }, timestamp: new Date() });
  }
}
