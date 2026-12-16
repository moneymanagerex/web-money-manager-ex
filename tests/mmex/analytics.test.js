const test = require("node:test");
const assert = require("node:assert/strict");

// We test the analytics module directly by importing it.
// The module uses window.__amplitudeTrack and window.location, guarding for their absence.

function createMockTrack() {
  const events = [];
  const fn = (name, properties) => {
    events.push({ name, properties });
  };
  fn.events = events;
  return fn;
}

/**
 * Set up a mock globalThis.window with __amplitudeTrack and location.
 * Returns a cleanup function.
 */
function mockWindow(trackFn, hostname) {
  globalThis.window = {
    __amplitudeTrack: trackFn,
    location: { hostname: hostname || "pocket.moneymanagerex.org" },
    addEventListener: () => {},
    dispatchEvent: () => {},
    scrollY: 0
  };
  return () => delete globalThis.window;
}

// Helper to reset the module state between tests.
// Since ES module imports are cached, we need to dynamically import a fresh instance.
let moduleCounter = 0;
async function freshModule() {
  const mod = await import(`../../PocketBaseWebApp/src/analytics.mjs?test=${moduleCounter++}`);
  return mod;
}

test("initAmplitude returns false when track function is not available", async () => {
  const { initAmplitude } = await freshModule();
  globalThis.window = {};
  assert.equal(initAmplitude(), false);
  delete globalThis.window;
});

test("initAmplitude binds to track function and returns true", async () => {
  const { initAmplitude } = await freshModule();
  const cleanup = mockWindow(createMockTrack());
  assert.equal(initAmplitude(), true);
  cleanup();
});

test("trackTabViewed fires event with correct schema", async () => {
  const { initAmplitude, trackTabViewed } = await freshModule();
  const trackFn = createMockTrack();
  const cleanup = mockWindow(trackFn);
  initAmplitude();

  trackTabViewed("dashboard");
  assert.equal(trackFn.events.length, 1);
  assert.equal(trackFn.events[0].name, "tab_viewed");
  assert.equal(trackFn.events[0].properties.tab_name, "overview");
  assert.equal(trackFn.events[0].properties.previous_tab, undefined);

  trackTabViewed("accounts");
  assert.equal(trackFn.events.length, 2);
  assert.equal(trackFn.events[1].properties.tab_name, "accounts");
  assert.equal(trackFn.events[1].properties.previous_tab, "overview");

  trackTabViewed("transactions");
  assert.equal(trackFn.events.length, 3);
  assert.equal(trackFn.events[2].properties.tab_name, "transactions");
  assert.equal(trackFn.events[2].properties.previous_tab, "accounts");

  cleanup();
});

test("trackTabViewed does not fire for same-tab navigation", async () => {
  const { initAmplitude, trackTabViewed } = await freshModule();
  const trackFn = createMockTrack();
  const cleanup = mockWindow(trackFn);
  initAmplitude();

  trackTabViewed("dashboard");
  assert.equal(trackFn.events.length, 1);

  // Clicking the same tab again should not fire.
  trackTabViewed("dashboard");
  assert.equal(trackFn.events.length, 1);

  trackTabViewed("accounts");
  assert.equal(trackFn.events.length, 2);

  // Re-navigating to accounts should not fire.
  trackTabViewed("accounts");
  assert.equal(trackFn.events.length, 2);

  cleanup();
});

test("trackTabViewed ignores unknown view identifiers", async () => {
  const { initAmplitude, trackTabViewed } = await freshModule();
  const trackFn = createMockTrack();
  const cleanup = mockWindow(trackFn);
  initAmplitude();

  trackTabViewed("nonexistent-view");
  assert.equal(trackFn.events.length, 0);

  // Valid view still works after unknown.
  trackTabViewed("dashboard");
  assert.equal(trackFn.events.length, 1);

  cleanup();
});

test("trackTabViewed is safe when SDK is not initialized", async () => {
  const { trackTabViewed } = await freshModule();
  // Should not throw — just silently do nothing.
  assert.doesNotThrow(() => trackTabViewed("dashboard"));
  assert.doesNotThrow(() => trackTabViewed("accounts"));
});

test("trackTabViewed buffers the first view until SDK is ready", async () => {
  const { initAmplitude, trackTabViewed } = await freshModule();

  // Track before SDK is ready — should buffer.
  trackTabViewed("dashboard");

  // Now set up SDK.
  const trackFn = createMockTrack();
  const cleanup = mockWindow(trackFn);
  initAmplitude();

  // Buffered event should fire.
  assert.equal(trackFn.events.length, 1);
  assert.equal(trackFn.events[0].properties.tab_name, "overview");

  // Normal tracking works.
  trackTabViewed("accounts");
  assert.equal(trackFn.events.length, 2);

  cleanup();
});

test("resetAnalytics clears previous tab state", async () => {
  const { initAmplitude, trackTabViewed, resetAnalytics } = await freshModule();
  const trackFn = createMockTrack();
  const cleanup = mockWindow(trackFn);
  initAmplitude();

  trackTabViewed("dashboard");
  trackTabViewed("accounts");
  assert.equal(trackFn.events.length, 2);

  resetAnalytics();

  // After reset, navigating to the same tab should fire again.
  trackTabViewed("accounts");
  assert.equal(trackFn.events.length, 3);
  assert.equal(trackFn.events[2].properties.tab_name, "accounts");
  assert.equal(trackFn.events[2].properties.previous_tab, undefined); // No previous.

  cleanup();
});

test("event properties contain only allowed keys and no sensitive data", async () => {
  const { initAmplitude, trackTabViewed } = await freshModule();
  const trackFn = createMockTrack();
  const cleanup = mockWindow(trackFn, "pocket.moneymanagerex.org");
  initAmplitude();

  trackTabViewed("dashboard");
  trackTabViewed("transactions");
  trackTabViewed("accounts");

  const allowedKeys = new Set(["tab_name", "previous_tab", "deployment_domain"]);
  for (const event of trackFn.events) {
    const keys = Object.keys(event.properties);
    for (const key of keys) {
      assert.ok(allowedKeys.has(key), `Unexpected property key: ${key}`);
    }
    assert.ok(keys.includes("tab_name"));
    for (const [, value] of Object.entries(event.properties)) {
      // Values must be strings or undefined — never amounts, names, or numeric IDs.
      if (value !== undefined) {
        assert.equal(typeof value, "string");
      }
    }
  }

  cleanup();
});

test("deployment_domain contains only the hostname (no port, path, query, fragment)", async () => {
  const { initAmplitude, trackTabViewed } = await freshModule();
  const trackFn = createMockTrack();
  const cleanup = mockWindow(trackFn, "pocket.moneymanagerex.org");
  initAmplitude();

  trackTabViewed("dashboard");
  assert.equal(trackFn.events.length, 1);
  assert.equal(trackFn.events[0].properties.deployment_domain, "pocket.moneymanagerex.org");

  // Verify domain changes are reflected.
  globalThis.window.location.hostname = "localhost";
  trackTabViewed("accounts");
  assert.equal(trackFn.events[1].properties.deployment_domain, "localhost");

  cleanup();
});

test("deployment_domain is undefined when location is unavailable", async () => {
  const { initAmplitude, trackTabViewed } = await freshModule();
  const trackFn = createMockTrack();
  // Simulate an environment where location is not available.
  globalThis.window = {
    __amplitudeTrack: trackFn,
    get location() { throw new Error("not available"); },
    addEventListener: () => {},
    dispatchEvent: () => {},
    scrollY: 0
  };
  initAmplitude();

  assert.doesNotThrow(() => trackTabViewed("dashboard"));
  assert.equal(trackFn.events.length, 1);
  assert.equal(trackFn.events[0].properties.deployment_domain, undefined);

  delete globalThis.window;
});

test("trackTabViewed catches errors without propagating", async () => {
  const { initAmplitude, trackTabViewed } = await freshModule();
  const badTrack = () => { throw new Error("network error"); };
  badTrack.events = [];
  const cleanup = mockWindow(badTrack);
  initAmplitude();

  // Should not throw.
  assert.doesNotThrow(() => trackTabViewed("dashboard"));
  assert.doesNotThrow(() => trackTabViewed("accounts"));

  cleanup();
});

test("all documented tab identifiers map correctly", async () => {
  const { initAmplitude, trackTabViewed } = await freshModule();
  const trackFn = createMockTrack();
  const cleanup = mockWindow(trackFn);
  initAmplitude();

  const mappings = [
    ["dashboard", "overview"],
    ["accounts", "accounts"],
    ["investments", "investments"],
    ["transactions", "transactions"],
    ["schedules", "schedules"],
    ["categories", "categories"],
    ["payees", "payees"],
    ["currencies", "currencies"]
  ];

  for (const [viewId, tabName] of mappings) {
    trackTabViewed(viewId);
    const last = trackFn.events[trackFn.events.length - 1];
    assert.equal(last.properties.tab_name, tabName, `viewId "${viewId}" should map to "${tabName}"`);
  }

  assert.equal(trackFn.events.length, mappings.length);
  cleanup();
});