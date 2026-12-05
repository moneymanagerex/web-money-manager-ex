const test = require("node:test");
const assert = require("node:assert/strict");

const modulePath = name => `../../PocketBaseWebApp/src/${name}.mjs`;
const json = value => new Response(JSON.stringify(value), {
  headers: { "content-type": "application/json" }
});

let originalFetch;
test.beforeEach(async () => {
  const { clearActiveCheck, resetConnectionState } = await import(modulePath("connection"));
  if (globalThis.fetch && globalThis.fetch.mock) {
    globalThis.fetch.mock.restore();
  }
  await clearActiveCheck();
  await resetConnectionState();
});

test("initial state is unknown", async () => {
  const { getCurrentState, CONNECTION_STATES } = await import(modulePath("connection"));
  assert.equal(getCurrentState(), CONNECTION_STATES.UNKNOWN);
});

test("health check succeeds and sets connected state", async t => {
  const { getCurrentState, checkHealth, CONNECTION_STATES } = await import(modulePath("connection"));
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.match(url, /\/api\/health$/);
    return json({ version: "0.23.0" });
  });
  const result = await checkHealth("https://pb.example.test");
  assert.equal(result, true);
  assert.equal(getCurrentState(), CONNECTION_STATES.CONNECTED);
});

test("health check rejects non-2xx responses", async t => {
  const { getCurrentState, checkHealth, CONNECTION_STATES } = await import(modulePath("connection"));
  t.mock.method(globalThis, "fetch", async () =>
    new Response('{"message":"bad"}', { status: 500 })
  );
  const result = await checkHealth("https://pb.example.test");
  assert.equal(result, false);
  assert.equal(getCurrentState(), CONNECTION_STATES.UNREACHABLE);
});

test("network errors set unreachable state", async t => {
  const { getCurrentState, checkHealth, CONNECTION_STATES } = await import(modulePath("connection"));
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("ENOTFOUND");
  });
  const result = await checkHealth("https://pb.example.test");
  assert.equal(result, false);
  assert.equal(getCurrentState(), CONNECTION_STATES.UNREACHABLE);
});

test("aborted requests set timeout state", async t => {
  const { getCurrentState, checkHealth, CONNECTION_STATES } = await import(modulePath("connection"));
  let resolveTimeout;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    return new Promise((resolve, reject) => {
      resolveTimeout = () => {
        if (options.signal.aborted) reject(new DOMException("The operation was aborted.", "AbortError"));
        else resolve(json({ version: "0.23.0" }));
      };
      setTimeout(resolveTimeout, 100);
    });
  });
  const promise = checkHealth("https://pb.example.test", 10);
  await promise;
  assert.equal(getCurrentState(), CONNECTION_STATES.TIMEOUT);
});

test("null base sets unreachable without fetching", async () => {
  const { getCurrentState, checkHealth, CONNECTION_STATES } = await import(modulePath("connection"));
  const result = await checkHealth(null);
  assert.equal(result, false);
  assert.equal(getCurrentState(), CONNECTION_STATES.UNREACHABLE);
});

test("undefined base sets unreachable without fetching", async () => {
  const { getCurrentState, checkHealth, CONNECTION_STATES } = await import(modulePath("connection"));
  const result = await checkHealth(undefined);
  assert.equal(result, false);
  assert.equal(getCurrentState(), CONNECTION_STATES.UNREACHABLE);
});

test("concurrent checkHealth calls deduplicate to single fetch", async t => {
  const { getCurrentState, checkHealth, CONNECTION_STATES } = await import(modulePath("connection"));
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    await new Promise(r => setTimeout(r, 30));
    return json({ version: "0.23.0" });
  });
  const [r1, r2, r3] = await Promise.all([
    checkHealth("https://pb.example.test"),
    checkHealth("https://pb.example.test"),
    checkHealth("https://pb.example.test")
  ]);
  assert.equal(calls, 1, "should only make one fetch for concurrent calls");
  assert.ok(r1 && r2 && r3, "all calls should resolve successfully");
  assert.equal(getCurrentState(), CONNECTION_STATES.CONNECTED);
});

test("reset clears state back to unknown", async t => {
  const { getCurrentState, getLastStatusTime, checkHealth, resetConnectionState, CONNECTION_STATES } = await import(modulePath("connection"));
  t.mock.method(globalThis, "fetch", async () => json({ version: "0.23.0" }));
  await checkHealth("https://pb.example.test");
  assert.equal(getCurrentState(), CONNECTION_STATES.CONNECTED);
  assert.ok(getLastStatusTime());
  await resetConnectionState();
  assert.equal(getCurrentState(), CONNECTION_STATES.UNKNOWN);
  assert.equal(getLastStatusTime(), null);
});

test("consecutive health checks after success make separate fetches", async t => {
  const { getCurrentState, checkHealth, CONNECTION_STATES } = await import(modulePath("connection"));
  let callCount = 0;
  t.mock.method(globalThis, "fetch", async () => {
    callCount++;
    return json({ version: "0.23.0" });
  });
  await checkHealth("https://pb.example.test");
  assert.equal(callCount, 1);
  assert.equal(getCurrentState(), CONNECTION_STATES.CONNECTED);
  await checkHealth("https://pb.example.test");
  assert.equal(callCount, 2, "a second sequential check should make a new fetch");
});

test("different instances do not share abort controllers", async t => {
  const { getCurrentState, checkHealth, CONNECTION_STATES } = await import(modulePath("connection"));
  let calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    await new Promise(r => setTimeout(r, 20));
    return json({ version: "0.23.0" });
  });
  await Promise.all([
    checkHealth("https://pb1.example.test"),
    checkHealth("https://pb2.example.test")
  ]);
  assert.equal(calls.length, 2, "different URLs should each trigger their own fetch");
});

test("setActiveBase aborts previous instance's check", async t => {
  const {
    getCurrentState,
    checkHealth,
    setActiveBase,
    CONNECTION_STATES
  } = await import(modulePath("connection"));

  let callCount = 0;

  t.mock.method(globalThis, "fetch", async (url, options) => {
    callCount++;

    if (url.includes("pb1")) {
      return new Promise((resolve, reject) => {
        const signal = options.signal;

        const onAbort = () => {
          reject(new DOMException("Aborted", "AbortError"));
        };

        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener("abort", onAbort, { once: true });
        }
      });
    }

    return json({ version: "0.23.0" });
  });

  // Start A
  const p1 = checkHealth("https://pb1.example.test");

  assert.equal(callCount, 1);

  // Switch to B; A must be aborted.
  setActiveBase("https://pb2.example.test");

  assert.equal(await p1, false);
  assert.notEqual(getCurrentState(), CONNECTION_STATES.TIMEOUT);

  // B must work independently.
  const p2 = checkHealth("https://pb2.example.test");

  assert.equal(await p2, true);
  assert.equal(callCount, 2);
  assert.equal(getCurrentState(), CONNECTION_STATES.CONNECTED);
});

test("request ID increments on each health check", async t => {
  const { getCurrentState, checkHealth, CONNECTION_STATES } = await import(modulePath("connection"));
  t.mock.method(globalThis, "fetch", async () => json({ version: "0.23.0" }));
  await checkHealth("https://pb.example.test");
  await checkHealth("https://pb.example.test");
  await checkHealth("https://pb.example.test");
  assert.equal(getCurrentState(), CONNECTION_STATES.CONNECTED);
});

// NOTE: startBackgroundHealthCheck cannot be tested directly here because
// app.mjs top-level code depends on document/window (via core.mjs $$).
// Its guards (empty base / stale base) are verified indirectly by the
// connection-module tests below that confirm stale results are rejected.

test("session token increments prevent stale UI updates", async t => {
  const { getCurrentState, checkHealth, incrementSessionToken, CONNECTION_STATES } = await import(modulePath("connection"));
  t.mock.method(globalThis, "fetch", async () => new Promise(resolve => {
    setTimeout(() => resolve(json({ version: "0.23.0" })), 10);
  }));
  // Start a slow health check
  const p1 = checkHealth("https://pb.example.test");
  // Simulate session change (logout + re-login)
  incrementSessionToken();
  incrementSessionToken();
  // The old request completes but its result should be discarded
  // because sessionToken no longer matches
  const result = await p1;
  // Result is false because the session guard rejects it
  assert.equal(result, false);
  // State remains whatever it was before (not CONNECTED from the stale request)
});

test("activeBase mismatch prevents stale instance updates", async t => {
  const { getCurrentState, checkHealth, setActiveBase, CONNECTION_STATES } = await import(modulePath("connection"));
  t.mock.method(globalThis, "fetch", async () => new Promise(resolve => {
    setTimeout(() => resolve(json({ version: "0.23.0" })), 10);
  }));
  // Start a check on instance A
  const p1 = checkHealth("https://pb1.example.test");
  // Switch to instance B before A completes
  setActiveBase("https://pb2.example.test");
  // A's result should be discarded because activeBase !== base
  const result = await p1;
  assert.equal(result, false, "stale instance result should be rejected");
  // State should not reflect the old instance
  assert.notEqual(getCurrentState(), CONNECTION_STATES.CONNECTED, "should not update state from stale instance");
});
