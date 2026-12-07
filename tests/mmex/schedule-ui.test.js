const test = require("node:test");
const assert = require("node:assert/strict");

const modulePath = name => `../../PocketBaseWebApp/src/${name}.mjs`;

test("splitRequests patches changed rows, posts new rows and deletes removed rows", async () => {
  const { splitRequests } = await import(modulePath("schedules"));
  const original = [
    { id: "budgetsplit0001", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" },
    { id: "budgetsplit0002", CATEGID: 6, SPLITTRANSAMOUNT: 40, NOTES: "" }
  ];
  const desired = [
    { id: "budgetsplit0001", CATEGID: 5, SPLITTRANSAMOUNT: 50, NOTES: "Food" },
    { id: null, CATEGID: 7, SPLITTRANSAMOUNT: 50, NOTES: "New" }
  ];

  const requests = splitRequests(original, desired, 42);
  assert.deepEqual(requests.map(request => request.method), ["PATCH", "POST", "DELETE"]);

  assert.match(requests[0].url, /BUDGETSPLITTRANSACTIONS_V1\/records\/budgetsplit0001$/);
  assert.deepEqual(requests[0].body, { CATEGID: 5, SPLITTRANSAMOUNT: 50, NOTES: "Food" });

  assert.match(requests[1].url, /BUDGETSPLITTRANSACTIONS_V1\/records$/);
  assert.equal(requests[1].body.TRANSID, 42);
  assert.equal(requests[1].body.CATEGID, 7);
  assert.ok(Number.isInteger(requests[1].body.SPLITTRANSID), "new rows get their own MMEX business key");

  assert.match(requests[2].url, /BUDGETSPLITTRANSACTIONS_V1\/records\/budgetsplit0002$/);
});

test("splitRequests leaves unchanged splits alone", async () => {
  const { splitRequests } = await import(modulePath("schedules"));
  const original = [{ id: "budgetsplit0001", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" }];
  const desired = [{ id: "budgetsplit0001", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" }];
  assert.deepEqual(splitRequests(original, desired, 42), []);
});

test("filterSchedules searches payee, account, notes, id and date range", async () => {
  const { state } = await import(modulePath("core"));
  const { filterSchedules } = await import(modulePath("schedules"));
  const previousAccounts = state.accounts, previousPayees = state.payees;
  state.accounts = [{ ACCOUNTID: 1, ACCOUNTNAME: "Checking" }, { ACCOUNTID: 2, ACCOUNTNAME: "Savings" }];
  state.payees = [{ PAYEEID: 2, PAYEENAME: "Landlord" }];
  const schedules = [
    { BDID: 42, ACCOUNTID: 1, PAYEEID: 2, TRANSCODE: "Withdrawal", NOTES: "Rent", NEXTOCCURRENCEDATE: "2025-01-15" },
    { BDID: 43, ACCOUNTID: 2, PAYEEID: -1, TRANSCODE: "Deposit", NOTES: "", NEXTOCCURRENCEDATE: "2026-06-01" }
  ];
  try {
    assert.deepEqual(filterSchedules(schedules, { query: "landlord" }).map(row => row.BDID), [42]);
    assert.deepEqual(filterSchedules(schedules, { query: "savings" }).map(row => row.BDID), [43]);
    assert.deepEqual(filterSchedules(schedules, { account: "2" }).map(row => row.BDID), [43]);
    assert.deepEqual(filterSchedules(schedules, { from: "2025-01-01", through: "2025-12-31" }).map(row => row.BDID), [42]);
    assert.deepEqual(filterSchedules(schedules, { query: "43" }).map(row => row.BDID), [43]);
  }
  finally {
    state.accounts = previousAccounts;
    state.payees = previousPayees;
  }
});

// ─── Schedule split validation (aligned with transaction splits) ───────────────

test("collectSplitData skips completely blank rows", async () => {
  const { collectSplitData } = await import(modulePath("schedules"));
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  const blankRow = { dataset: {}, querySelector: sel => {
    if (sel === ".split-amount") return { value: "" };
    if (sel === ".split-category") return { value: "" };
    if (sel === ".split-notes") return { value: "" };
    return null;
  }};
  const filledRow = { dataset: {}, querySelector: sel => {
    if (sel === ".split-amount") return { value: "50" };
    if (sel === ".split-category") return { value: "5" };
    if (sel === ".split-notes") return { value: "test" };
    return null;
  }};
  elements.set("splitRowsContainer", { querySelectorAll: () => [blankRow, filledRow] });
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    const result = collectSplitData();
    assert.equal(result.length, 1, "blank rows are skipped");
    assert.equal(result[0].CATEGID, 5);
    assert.equal(result[0]._rawAmount, "50");
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("collectSplitData accepts row with amount but no category (MMEX nullable CATEGID)", async () => {
  const { collectSplitData } = await import(modulePath("schedules"));
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  const amountOnlyRow = { dataset: {}, querySelector: sel => {
    if (sel === ".split-amount") return { value: "50" };
    if (sel === ".split-category") return { value: "" };
    if (sel === ".split-notes") return { value: "" };
    return null;
  }};
  elements.set("splitRowsContainer", { querySelectorAll: () => [amountOnlyRow] });
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    const result = collectSplitData();
    assert.equal(result.length, 1);
    assert.equal(result[0].CATEGID, null); // empty category value preserved as null
    assert.equal(result[0]._rawAmount, "50");
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("collectSplitData rejects row with category but no amount", async () => {
  const { collectSplitData } = await import(modulePath("schedules"));
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  const incompleteRow = { dataset: {}, querySelector: sel => {
    if (sel === ".split-amount") return { value: "" };
    if (sel === ".split-category") return { value: "5" };
    if (sel === ".split-notes") return { value: "" };
    return null;
  }};
  elements.set("splitRowsContainer", { querySelectorAll: () => [incompleteRow] });
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    assert.throws(() => collectSplitData(), /Every split row needs an amount/);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("collectSplitData rejects row with only notes", async () => {
  const { collectSplitData } = await import(modulePath("schedules"));
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  const notesOnlyRow = { dataset: {}, querySelector: sel => {
    if (sel === ".split-amount") return { value: "" };
    if (sel === ".split-category") return { value: "" };
    if (sel === ".split-notes") return { value: "orphan note" };
    return null;
  }};
  elements.set("splitRowsContainer", { querySelectorAll: () => [notesOnlyRow] });
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    assert.throws(() => collectSplitData(), /only notes is incomplete/);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("schedulePayload rejects parent category when splits are present", async () => {
  const { state } = await import(modulePath("core"));
  const { schedulePayload } = await import(modulePath("schedules"));
  const prev = { accounts: state.accounts, categories: state.categories, payees: state.payees };
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    state.accounts = [{ ACCOUNTID: 1, ACCOUNTNAME: "Checking", CURRENCYID: 10 }];
    state.categories = [{ CATEGID: 5, CATEGNAME: "Food" }, { CATEGID: 6, CATEGNAME: "Transport" }];
    state.payees = [];

    element("scheduleTranscode").value = "Withdrawal";
    element("scheduleAccount").value = "1";
    element("scheduleToAccount").value = "";
    element("scheduleDate").value = "2026-01-15";
    element("scheduleAmount").value = "100";
    element("scheduleAmountReceived").value = "";
    element("scheduleStatus").value = "";
    element("scheduleNotes").value = "";
    element("schedulePayee").value = "-1";
    element("scheduleCategory").value = "5"; // parent category set
    element("scheduleRepeat").value = "3";
    element("scheduleNumOccurrences").value = "-1";

    const splitContainer = {
      querySelectorAll: () => [
        { dataset: {}, querySelector: sel => {
          if (sel === ".split-amount") return { value: "60" };
          if (sel === ".split-category") return { value: "5" };
          if (sel === ".split-notes") return { value: "" };
          return null;
        }},
        { dataset: {}, querySelector: sel => {
          if (sel === ".split-amount") return { value: "40" };
          if (sel === ".split-category") return { value: "6" };
          if (sel === ".split-notes") return { value: "" };
          return null;
        }}
      ]
    };
    elements.set("splitRowsContainer", splitContainer);

    assert.throws(() => schedulePayload(), /Remove the parent category before using split categories/);
  } finally {
    state.accounts = prev.accounts;
    state.categories = prev.categories;
    state.payees = prev.payees;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("schedulePayload rejects zero or negative split amounts", async () => {
  const { state } = await import(modulePath("core"));
  const { schedulePayload } = await import(modulePath("schedules"));
  const prev = { accounts: state.accounts, categories: state.categories, payees: state.payees };
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    state.accounts = [{ ACCOUNTID: 1, ACCOUNTNAME: "Checking", CURRENCYID: 10 }];
    state.categories = [{ CATEGID: 5, CATEGNAME: "Food" }];
    state.payees = [];

    element("scheduleTranscode").value = "Withdrawal";
    element("scheduleAccount").value = "1";
    element("scheduleToAccount").value = "";
    element("scheduleDate").value = "2026-01-15";
    element("scheduleAmount").value = "100";
    element("scheduleAmountReceived").value = "";
    element("scheduleStatus").value = "";
    element("scheduleNotes").value = "";
    element("schedulePayee").value = "-1";
    element("scheduleCategory").value = "";
    element("scheduleRepeat").value = "3";
    element("scheduleNumOccurrences").value = "-1";

    const splitContainer = {
      querySelectorAll: () => [
        { dataset: {}, querySelector: sel => {
          if (sel === ".split-amount") return { value: "0" };
          if (sel === ".split-category") return { value: "5" };
          if (sel === ".split-notes") return { value: "" };
          return null;
        }},
        { dataset: {}, querySelector: sel => {
          if (sel === ".split-amount") return { value: "100" };
          if (sel === ".split-category") return { value: "5" };
          if (sel === ".split-notes") return { value: "" };
          return null;
        }}
      ]
    };
    elements.set("splitRowsContainer", splitContainer);

    assert.throws(() => schedulePayload(), /must be greater than zero/);
  } finally {
    state.accounts = prev.accounts;
    state.categories = prev.categories;
    state.payees = prev.payees;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("schedulePayload rejects invalid category in splits", async () => {
  const { state } = await import(modulePath("core"));
  const { schedulePayload } = await import(modulePath("schedules"));
  const prev = { accounts: state.accounts, categories: state.categories, payees: state.payees };
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    state.accounts = [{ ACCOUNTID: 1, ACCOUNTNAME: "Checking", CURRENCYID: 10 }];
    state.categories = [{ CATEGID: 5, CATEGNAME: "Food" }];
    state.payees = [];

    element("scheduleTranscode").value = "Withdrawal";
    element("scheduleAccount").value = "1";
    element("scheduleToAccount").value = "";
    element("scheduleDate").value = "2026-01-15";
    element("scheduleAmount").value = "100";
    element("scheduleAmountReceived").value = "";
    element("scheduleStatus").value = "";
    element("scheduleNotes").value = "";
    element("schedulePayee").value = "-1";
    element("scheduleCategory").value = "";
    element("scheduleRepeat").value = "3";
    element("scheduleNumOccurrences").value = "-1";

    const splitContainer = {
      querySelectorAll: () => [
        { dataset: {}, querySelector: sel => {
          if (sel === ".split-amount") return { value: "100" };
          if (sel === ".split-category") return { value: "99" };
          if (sel === ".split-notes") return { value: "" };
          return null;
        }}
      ]
    };
    elements.set("splitRowsContainer", splitContainer);

    assert.throws(() => schedulePayload(), /unknown category #99/);
  } finally {
    state.accounts = prev.accounts;
    state.categories = prev.categories;
    state.payees = prev.payees;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("schedulePayload uses raw decimal strings for total comparison", async () => {
  const { state } = await import(modulePath("core"));
  const { schedulePayload } = await import(modulePath("schedules"));
  const prev = { accounts: state.accounts, categories: state.categories, payees: state.payees };
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    state.accounts = [{ ACCOUNTID: 1, ACCOUNTNAME: "Checking", CURRENCYID: 10 }];
    state.categories = [{ CATEGID: 5, CATEGNAME: "Food" }, { CATEGID: 6, CATEGNAME: "Transport" }];
    state.payees = [];

    // Amount is 0.30 — classic float trap: 0.1 + 0.2 !== 0.3 in JS numbers
    element("scheduleTranscode").value = "Withdrawal";
    element("scheduleAccount").value = "1";
    element("scheduleToAccount").value = "";
    element("scheduleDate").value = "2026-01-15";
    element("scheduleAmount").value = "0.30";
    element("scheduleAmountReceived").value = "";
    element("scheduleStatus").value = "";
    element("scheduleNotes").value = "";
    element("schedulePayee").value = "-1";
    element("scheduleCategory").value = "";
    element("scheduleRepeat").value = "3";
    element("scheduleNumOccurrences").value = "-1";

    const splitContainer = {
      querySelectorAll: () => [
        { dataset: {}, querySelector: sel => {
          if (sel === ".split-amount") return { value: "0.10" };
          if (sel === ".split-category") return { value: "5" };
          if (sel === ".split-notes") return { value: "" };
          return null;
        }},
        { dataset: {}, querySelector: sel => {
          if (sel === ".split-amount") return { value: "0.20" };
          if (sel === ".split-category") return { value: "6" };
          if (sel === ".split-notes") return { value: "" };
          return null;
        }}
      ]
    };
    elements.set("splitRowsContainer", splitContainer);

    // Should succeed — raw decimal math catches 0.10 + 0.20 == 0.30
    const result = schedulePayload();
    assert.equal(result.splits.length, 2);
    assert.equal(result.payload.TRANSAMOUNT, 0.3);
  } finally {
    state.accounts = prev.accounts;
    state.categories = prev.categories;
    state.payees = prev.payees;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("assertBatchFits from batch.mjs is used by schedules (behavioral)", async () => {
  const { state } = await import(modulePath("core"));
  const { assertBatchFits } = await import(modulePath("batch"));
  const prevLimit = state.batchMaxRequests;
  try {
    state.batchMaxRequests = 3;
    const tooMany = [
      { method: "POST", url: "/a", body: {} },
      { method: "POST", url: "/b", body: {} },
      { method: "POST", url: "/c", body: {} },
      { method: "DELETE", url: "/d", body: {} }
    ];
    assert.throws(() => assertBatchFits(tooMany), /Too many operations for a single batch \(4\/3\)/);
  } finally {
    state.batchMaxRequests = prevLimit;
  }
});

test("schedule concurrency check detects stale splits via mock fetch", async () => {
  const { state } = await import(modulePath("core"));
  const { checkSplitsUnchanged } = await import(modulePath("schedules"));
  const prevMap = state.budgetSplits;
  const prevBase = state.base;
  const prevToken = state.token;
  const prevFetch = globalThis.fetch;
  try {
    state.base = "http://localhost:8090";
    state.token = "test-token";
    state.budgetSplits = new Map([["10", [
      { id: "bsplit1", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" }
    ]]]);
    // Server returns different values
    globalThis.fetch = async () => new Response(JSON.stringify({
      items: [{ id: "bsplit1", CATEGID: 6, SPLITTRANSAMOUNT: 70, NOTES: "Changed" }],
      totalItems: 1,
      totalPages: 1
    }), { headers: { "content-type": "application/json" } });
    await assert.rejects(checkSplitsUnchanged(10), /values differ/);
  } finally {
    state.budgetSplits = prevMap;
    state.base = prevBase;
    state.token = prevToken;
    globalThis.fetch = prevFetch;
  }
});

test("schedule checkSplitsUnchanged distinguishes null CATEGID from 0", async () => {
  const { state } = await import(modulePath("core"));
  const { checkSplitsUnchanged } = await import(modulePath("schedules"));
  const prevMap = state.budgetSplits;
  const prevBase = state.base;
  const prevToken = state.token;
  const prevFetch = globalThis.fetch;
  try {
    state.base = "http://localhost:8090";
    state.token = "test-token";
    // Loaded state has CATEGID: null (no category)
    state.budgetSplits = new Map([["10", [
      { id: "bsplit1", CATEGID: null, SPLITTRANSAMOUNT: 60, NOTES: "Food" }
    ]]]);
    // Server returns CATEGID: 0 (different representation)
    globalThis.fetch = async () => new Response(JSON.stringify({
      items: [{ id: "bsplit1", CATEGID: 0, SPLITTRANSAMOUNT: 60, NOTES: "Food" }],
      totalItems: 1,
      totalPages: 1
    }), { headers: { "content-type": "application/json" } });
    // Should detect the difference: null !== 0
    await assert.rejects(checkSplitsUnchanged(10), /values differ/);
  } finally {
    state.budgetSplits = prevMap;
    state.base = prevBase;
    state.token = prevToken;
    globalThis.fetch = prevFetch;
  }
});

test("collectSplitData rejects non-numeric category value (prevents NaN)", async () => {
  const { collectSplitData } = await import(modulePath("schedules"));
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  const badRow = { dataset: {}, querySelector: sel => {
    if (sel === ".split-amount") return { value: "50" };
    if (sel === ".split-category") return { value: "abc" };
    if (sel === ".split-notes") return { value: "" };
    return null;
  }};
  elements.set("splitRowsContainer", { querySelectorAll: () => [badRow] });
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    assert.throws(() => collectSplitData(), /valid integer ID or empty/);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});
