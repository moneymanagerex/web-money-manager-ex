const test = require("node:test");
const assert = require("node:assert/strict");

const modulePath = name => `../../PocketBaseWebApp/src/${name}.mjs`;
const EXEC_DATE = "2025-01-15";
const RECORD_ID = "schedrecord0001";

const json = (value, init = {}) => new Response(JSON.stringify(value), {
  status: init.status ?? 200,
  headers: { "content-type": "application/json" }
});
const notFound = () => json({ status: 404, message: "The requested resource wasn't found." }, { status: 404 });

function makeSchedule(overrides = {}) {
  return {
    id: RECORD_ID,
    BDID: 42,
    TRANSCODE: "Withdrawal",
    ACCOUNTID: 1,
    TOACCOUNTID: null,
    PAYEEID: 2,
    CATEGID: null,
    TRANSAMOUNT: 100,
    TOTRANSAMOUNT: null,
    NOTES: "Rent",
    STATUS: "",
    REPEATS: 3,
    NUMOCCURRENCES: -1,
    TRANSDATE: EXEC_DATE,
    NEXTOCCURRENCEDATE: EXEC_DATE,
    ...overrides
  };
}

async function setup(overrides = {}, splits = []) {
  const { state } = await import(modulePath("core"));
  state.base = "https://example.test";
  state.token = "token";
  state.schedules = [makeSchedule(overrides)];
  state.budgetSplitTransactions = new Map(splits.length ? [["42", splits]] : []);
  return import(modulePath("schedule-execution"));
}

function mockFetch(t, handler) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method ?? "GET", body: options.body });
    return handler({ url: String(url), method: options.method ?? "GET", body: options.body }, calls);
  });
  return calls;
}

test("occurrenceRecordId is stable, unique per occurrence and PocketBase compatible", async () => {
  const { occurrenceRecordId } = await import(modulePath("schedule-execution"));
  const first = occurrenceRecordId(RECORD_ID, EXEC_DATE);
  assert.match(first, /^[a-z0-9]{15}$/);
  assert.equal(first, occurrenceRecordId(RECORD_ID, EXEC_DATE), "same occurrence has the same id");
  assert.notEqual(first, occurrenceRecordId(RECORD_ID, "2025-02-15"), "next occurrence has a new id");
  assert.notEqual(first, occurrenceRecordId("schedrecord0002", EXEC_DATE), "different schedule has a new id");
});

test("executeSchedule creates the transaction and advances the schedule in one batch", async () => {
  const { executeSchedule, occurrenceRecordId } = await setup();
  let batch = null;
  mockFetch(test, ({ method, url, body }) => {
    if (method === "GET") return notFound();
    if (url.endsWith("/api/batch")) {
      batch = JSON.parse(body);
      return json([]);
    }
    throw Error(`unexpected request ${method} ${url}`);
  });

  const result = await executeSchedule(42);
  assert.equal(result.success, true);
  assert.match(result.message, /Next occurrence 2025-02-15/);
  assert.equal(batch.requests.length, 2);

  const [create, advance] = batch.requests;
  assert.equal(create.method, "POST");
  assert.match(create.url, /\/api\/collections\/CHECKINGACCOUNT_V1\/records$/);
  assert.equal(create.body.id, occurrenceRecordId(RECORD_ID, EXEC_DATE));
  assert.equal(create.body.TRANSCODE, "Withdrawal");
  assert.equal(create.body.TRANSAMOUNT, 100);
  assert.match(create.body.NOTES, /Auto-generated from schedule #42/);

  assert.equal(advance.method, "PATCH");
  assert.match(advance.url, /\/api\/collections\/BILLSDEPOSITS_V1\/records\/schedrecord0001$/);
  assert.deepEqual(advance.body, {
    NEXTOCCURRENCEDATE: "2025-02-15",
    TRANSDATE: "2025-02-15",
    NUMOCCURRENCES: -1
  });
});

test("executeSchedule copies budget splits with their own business ids", async () => {
  const { executeSchedule } = await setup({}, [
    { id: "budgetsplit0001", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" },
    { id: "budgetsplit0002", CATEGID: 6, SPLITTRANSAMOUNT: 40, NOTES: "" }
  ]);
  let batch = null;
  mockFetch(test, ({ method, url, body }) => {
    if (method === "GET") return notFound();
    batch = JSON.parse(body);
    return json([]);
  });

  const result = await executeSchedule(42);
  assert.equal(result.success, true);
  assert.match(result.message, /\(2 splits\)/);
  assert.equal(batch.requests.length, 4);

  const create = batch.requests[0];
  const splits = batch.requests.slice(1, 3);
  assert.equal(splits[0].url.endsWith("/api/collections/SPLITTRANSACTIONS_V1/records"), true);
  assert.equal(splits[0].body.TRANSID, create.body.TRANSID);
  assert.equal(splits[0].body.SPLITTRANSAMOUNT, 60);
  assert.ok(splits[0].body.SPLITTRANSID);
  assert.notEqual(splits[0].body.SPLITTRANSID, splits[1].body.SPLITTRANSID);
  assert.equal(batch.requests[3].method, "PATCH");
});

test("executeSchedule removes the schedule and its splits after the last occurrence", async () => {
  const { executeSchedule } = await setup({ NUMOCCURRENCES: 1 }, [
    { id: "budgetsplit0001", CATEGID: 5, SPLITTRANSAMOUNT: 100, NOTES: "" }
  ]);
  let batch = null;
  mockFetch(test, ({ method, body }) => {
    if (method === "GET") return notFound();
    batch = JSON.parse(body);
    return json([]);
  });

  const result = await executeSchedule(42);
  assert.equal(result.success, true);
  assert.match(result.message, /series is complete/);
  const deletes = batch.requests.filter(request => request.method === "DELETE");
  assert.equal(deletes.length, 2);
  assert.match(deletes[0].url, /BUDGETSPLITTRANSACTIONS_V1\/records\/budgetsplit0001$/);
  assert.match(deletes[1].url, /BILLSDEPOSITS_V1\/records\/schedrecord0001$/);
});

test("executeSchedule reports an already executed occurrence and advances a stale schedule", async () => {
  const { executeSchedule } = await setup();
  let batch = null;
  const calls = mockFetch(test, ({ method, url, body }, calls) => {
    if (method === "GET" && url.includes("/CHECKINGACCOUNT_V1/records/"))
      return json({ id: "existingtx00001" });
    if (method === "GET" && url.includes("/BILLSDEPOSITS_V1/records/"))
      return json(makeSchedule());
    batch = JSON.parse(body);
    return json([]);
  });

  const result = await executeSchedule(42);
  assert.equal(result.success, true);
  assert.match(result.message, /already executed/);
  assert.match(result.message, /advanced/);
  assert.equal(calls.filter(call => call.method === "GET").length, 2, "transaction lookup then schedule check");
  assert.equal(batch.requests.length, 1);
  assert.equal(batch.requests[0].method, "PATCH");
});

test("executeSchedule recovers when the batch response is lost but the commit succeeded", async () => {
  const { executeSchedule } = await setup();
  let lookups = 0;
  let batchCalls = 0;
  mockFetch(test, ({ method, url, body }) => {
    if (method === "GET" && url.includes("/CHECKINGACCOUNT_V1/records/")) {
      lookups++;
      return lookups === 1 ? notFound() : json({ id: "existingtx00001" });
    }
    if (method === "GET" && url.includes("/BILLSDEPOSITS_V1/records/"))
      return json(makeSchedule({ NEXTOCCURRENCEDATE: "2025-02-15" }));
    batchCalls++;
    return json({ message: "Batch transaction failed." }, { status: 400 });
  });

  const result = await executeSchedule(42);
  assert.equal(result.success, true);
  assert.match(result.message, /already executed/);
  assert.equal(batchCalls, 1, "no second transaction batch is sent");
});

test("executeSchedule reports an unknown result without creating a retry", async () => {
  const { executeSchedule } = await setup();
  mockFetch(test, ({ method }) => {
    if (method === "GET") return notFound();
    throw new TypeError("network down");
  });

  const result = await executeSchedule(42);
  assert.equal(result.success, false);
  assert.equal(result.uncertain, true);
  assert.match(result.message, /unknown/i);
});

test("executeSchedule explains a disabled batch API", async () => {
  const { executeSchedule } = await setup();
  mockFetch(test, ({ method }) => {
    if (method === "GET") return notFound();
    return json({ message: "Batch requests are not allowed." }, { status: 403 });
  });

  const result = await executeSchedule(42);
  assert.equal(result.success, false);
  assert.match(result.message, /batch API is not enabled/);
});

test("executeSchedule refuses disabled schedules, unsupported recurrence and invalid data", async () => {
  const cases = [
    [{ STATUS: "V" }, /void/i],
    [{ STATUS: "Off" }, /off/i],
    [{ REPEATS: 99 }, /recurrence/],
    [{ TRANSCODE: "Cheque" }, /transaction type/],
    [{ NEXTOCCURRENCEDATE: "", TRANSDATE: "" }, /next occurrence date/],
    [{ TRANSAMOUNT: 0 }, /amount/],
    [{ TRANSCODE: "Transfer", TOACCOUNTID: 1 }, /destination/]
  ];
  let calls = 0;
  for (const [overrides, pattern] of cases) {
    const { executeSchedule } = await setup(overrides);
    const mock = test.mock.method(globalThis, "fetch", async () => {
      calls++;
      return notFound();
    });
    const result = await executeSchedule(42);
    assert.equal(result.success, false, JSON.stringify(overrides));
    assert.match(result.message, pattern);
    mock.mock.restore();
  }
  assert.equal(calls, 0, "validation happens before any request");
});

test("executeSchedule fills the transfer received amount from the schedule amount", async () => {
  const { executeSchedule } = await setup({ TRANSCODE: "Transfer", TOACCOUNTID: 2, TOTRANSAMOUNT: null });
  let batch = null;
  mockFetch(test, ({ method, body }) => {
    if (method === "GET") return notFound();
    batch = JSON.parse(body);
    return json([]);
  });

  const result = await executeSchedule(42);
  assert.equal(result.success, true);
  assert.equal(batch.requests[0].body.TOACCOUNTID, 2);
  assert.equal(batch.requests[0].body.TOTRANSAMOUNT, 100);
});
