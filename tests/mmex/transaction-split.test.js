const test = require("node:test");
const assert = require("node:assert/strict");

const modulePath = name => `../../PocketBaseWebApp/src/${name}.mjs`;
const json = value => new Response(JSON.stringify(value), {
  headers: { "content-type": "application/json" }
});

// ─── txSplitRequests (diff logic) ──────────────────────────────────────────────

test("txSplitRequests patches changed rows, posts new rows and deletes removed rows", async () => {
  const { txSplitRequests } = await import(modulePath("transactions"));
  const original = [
    { id: "splitrec0001", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" },
    { id: "splitrec0002", CATEGID: 6, SPLITTRANSAMOUNT: 40, NOTES: "" }
  ];
  const desired = [
    { id: "splitrec0001", CATEGID: 5, SPLITTRANSAMOUNT: 50, NOTES: "Food" },
    { id: null, CATEGID: 7, SPLITTRANSAMOUNT: 50, NOTES: "New" }
  ];

  const requests = txSplitRequests(original, desired, 42);
  assert.deepEqual(requests.map(r => r.method), ["PATCH", "POST", "DELETE"]);

  // Patch uses the PocketBase record id
  assert.match(requests[0].url, /SPLITTRANSACTIONS_V1\/records\/splitrec0001$/);
  assert.equal(requests[0].body.CATEGID, 5);
  assert.equal(requests[0].body.SPLITTRANSAMOUNT, 50);
  assert.equal(requests[0].body.NOTES, "Food");

  // Post creates a new split with TRANSID and SPLITTRANSID
  assert.match(requests[1].url, /SPLITTRANSACTIONS_V1\/records$/);
  assert.equal(requests[1].body.TRANSID, 42);
  assert.equal(requests[1].body.CATEGID, 7);
  assert.ok(Number.isInteger(requests[1].body.SPLITTRANSID));

  // Delete removes the original record that has no match in desired
  assert.match(requests[2].url, /SPLITTRANSACTIONS_V1\/records\/splitrec0002$/);
});

test("txSplitRequests leaves unchanged splits alone", async () => {
  const { txSplitRequests } = await import(modulePath("transactions"));
  const original = [{ id: "splitrec0001", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" }];
  const desired = [{ id: "splitrec0001", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" }];
  assert.deepEqual(txSplitRequests(original, desired, 42), []);
});

test("txSplitRequests handles empty original (all new)", async () => {
  const { txSplitRequests } = await import(modulePath("transactions"));
  const desired = [
    { id: null, CATEGID: 5, SPLITTRANSAMOUNT: 70, NOTES: "" },
    { id: null, CATEGID: 6, SPLITTRANSAMOUNT: 30, NOTES: "" }
  ];
  const requests = txSplitRequests([], desired, 99);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(r => r.method === "POST"));
  assert.ok(requests.every(r => r.body.TRANSID === 99));
});

test("txSplitRequests handles removing all splits", async () => {
  const { txSplitRequests } = await import(modulePath("transactions"));
  const original = [
    { id: "splitrec0001", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "" },
    { id: "splitrec0002", CATEGID: 6, SPLITTRANSAMOUNT: 40, NOTES: "" }
  ];
  const requests = txSplitRequests(original, [], 42);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(r => r.method === "DELETE"));
});

// ─── Amount precision (decimal math) ──────────────────────────────────────────

test("split amount validation uses exact decimal arithmetic for totals", async () => {
  const { decimal, sumDecimals } = await import(modulePath("balances"));
  // Classic floating-point trap: 0.1 + 0.2 !== 0.3 in JS numbers
  const total = sumDecimals(["0.10", "0.20"]);
  const target = decimal("0.3");
  // They should match exactly
  const scale = Math.max(total.scale, target.scale);
  assert.equal(
    total.units * 10n ** BigInt(scale - total.scale),
    target.units * 10n ** BigInt(scale - target.scale)
  );
  // And NOT match if we naively used Number
  assert.notEqual(0.1 + 0.2, 0.3);
});

test("parseStoredNumber rejects amounts that lose precision as JS numbers", async () => {
  const { parseStoredNumber } = await import(modulePath("balances"));
  // This should work fine
  assert.ok(Number.isFinite(parseStoredNumber("100.50")));
  // Amounts with excessive precision beyond 15 significant digits are rejected
  assert.throws(() => parseStoredNumber("1.23456789012345678"), /precision/);
});

// ─── Split row UI interaction helpers ──────────────────────────────────────────

test("addTxSplitRow and resetTxSplitRows manage the split container", async t => {
  const { addTxSplitRow, resetTxSplitRows } = await import(modulePath("transactions"));
  const previousDocument = globalThis.document;
  const elements = new Map();
  const makeRow = () => {
    const row = {
      dataset: {},
      querySelector: sel => {
        if (sel === ".split-amount") return { value: "" };
        if (sel === ".split-category") return { value: "" };
        if (sel === ".split-notes") return { value: "" };
        return null;
      },
      remove() { this._removed = true; }
    };
    return row;
  };
  let rows = [];
  const container = {
    innerHTML: "",
    querySelectorAll: () => rows,
    insertAdjacentHTML: function(html) { this._html = (this._html || "") + html; }
  };
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  element("txSplitRowsContainer");
  // Override with our container mock
  elements.set("txSplitRowsContainer", container);
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    resetTxSplitRows();
    assert.equal(container.innerHTML, "");
    // addTxSplitRow just calls insertAdjacentHTML on the real DOM;
    // here we verify it doesn't throw.
    addTxSplitRow();
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

// ─── Transfer restriction ──────────────────────────────────────────────────────

test("transactionPayload accepts splits for Transfer transactions", async t => {
  const { state } = await import(modulePath("core"));
  const { transactionPayload } = await import(modulePath("transactions"));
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
    state.accounts = [
      { ACCOUNTID: 1, ACCOUNTNAME: "Checking", CURRENCYID: 10 },
      { ACCOUNTID: 2, ACCOUNTNAME: "Savings", CURRENCYID: 10 }
    ];
    state.categories = [{ CATEGID: 5, CATEGNAME: "Food" }, { CATEGID: 6, CATEGNAME: "Transport" }];
    state.payees = [];

    // Set up form for a Transfer with splits
    element("newTxCode").value = "Transfer";
    element("newTxAccount").value = "1";
    element("newTxDestination").value = "2";
    element("newTxAmount").value = "100";
    element("newTxReceived").value = "100";
    element("newTxStatus").value = "";
    element("newTxNotes").value = "";
    element("newTxDate").value = "2026-01-15";
    element("newTxPayee").value = "-1";
    element("newTxCategory").value = "";

    // Mock split container with two rows summing to 100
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
    elements.set("txSplitRowsContainer", splitContainer);

    const result = transactionPayload();
    assert.equal(result.payload.TRANSCODE, "Transfer");
    assert.equal(result.splits.length, 2);
    assert.equal(result.payload.CATEGID, null);
  } finally {
    state.accounts = prev.accounts;
    state.categories = prev.categories;
    state.payees = prev.payees;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("transactionPayload rejects parent category when splits are present", async t => {
  const { state } = await import(modulePath("core"));
  const { transactionPayload } = await import(modulePath("transactions"));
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

    element("newTxCode").value = "Withdrawal";
    element("newTxAccount").value = "1";
    element("newTxDestination").value = "";
    element("newTxAmount").value = "100";
    element("newTxStatus").value = "";
    element("newTxNotes").value = "";
    element("newTxDate").value = "2026-01-15";
    element("newTxPayee").value = "-1";
    element("newTxCategory").value = "5"; // parent category set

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
    elements.set("txSplitRowsContainer", splitContainer);

    assert.throws(() => transactionPayload(), /Remove the parent category before using split categories/);
  } finally {
    state.accounts = prev.accounts;
    state.categories = prev.categories;
    state.payees = prev.payees;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

// ─── Validation edge cases ─────────────────────────────────────────────────────

test("transactionPayload rejects mismatched split totals", async t => {
  const { state } = await import(modulePath("core"));
  const { transactionPayload } = await import(modulePath("transactions"));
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

    element("newTxCode").value = "Withdrawal";
    element("newTxAccount").value = "1";
    element("newTxDestination").value = "";
    element("newTxAmount").value = "100";
    element("newTxStatus").value = "";
    element("newTxNotes").value = "";
    element("newTxDate").value = "2026-01-15";
    element("newTxPayee").value = "-1";
    element("newTxCategory").value = "";

    // Splits sum to 90, not 100
    const splitContainer = {
      querySelectorAll: () => [
        { dataset: {}, querySelector: sel => {
          if (sel === ".split-amount") return { value: "50" };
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
    elements.set("txSplitRowsContainer", splitContainer);

    assert.throws(() => transactionPayload(), /must add up to the transaction amount/);
  } finally {
    state.accounts = prev.accounts;
    state.categories = prev.categories;
    state.payees = prev.payees;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("transactionPayload rejects zero or negative split amounts", async t => {
  const { state } = await import(modulePath("core"));
  const { transactionPayload } = await import(modulePath("transactions"));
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

    element("newTxCode").value = "Withdrawal";
    element("newTxAccount").value = "1";
    element("newTxDestination").value = "";
    element("newTxAmount").value = "100";
    element("newTxStatus").value = "";
    element("newTxNotes").value = "";
    element("newTxDate").value = "2026-01-15";
    element("newTxPayee").value = "-1";
    element("newTxCategory").value = "";

    // One split with amount 0 and one with 100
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
    elements.set("txSplitRowsContainer", splitContainer);

    assert.throws(() => transactionPayload(), /must be greater than zero/);
  } finally {
    state.accounts = prev.accounts;
    state.categories = prev.categories;
    state.payees = prev.payees;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("transactionPayload rejects unknown non-zero category in splits", async t => {
  const { state } = await import(modulePath("core"));
  const { transactionPayload } = await import(modulePath("transactions"));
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

    element("newTxCode").value = "Withdrawal";
    element("newTxAccount").value = "1";
    element("newTxDestination").value = "";
    element("newTxAmount").value = "100";
    element("newTxStatus").value = "";
    element("newTxNotes").value = "";
    element("newTxDate").value = "2026-01-15";
    element("newTxPayee").value = "-1";
    element("newTxCategory").value = "";

    // Split references category 99 which doesn't exist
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
    elements.set("txSplitRowsContainer", splitContainer);

    assert.throws(() => transactionPayload(), /unknown category #99/);
  } finally {
    state.accounts = prev.accounts;
    state.categories = prev.categories;
    state.payees = prev.payees;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("transactionPayload accepts splits with no category (null CATEGID)", async t => {
  const { state } = await import(modulePath("core"));
  const { transactionPayload } = await import(modulePath("transactions"));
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

    element("newTxCode").value = "Withdrawal";
    element("newTxAccount").value = "1";
    element("newTxDestination").value = "";
    element("newTxAmount").value = "100";
    element("newTxStatus").value = "";
    element("newTxNotes").value = "";
    element("newTxDate").value = "2026-01-15";
    element("newTxPayee").value = "-1";
    element("newTxCategory").value = "";

    // Split with amount but no category (empty value -> CATEGID becomes null)
    const splitContainer = {
      querySelectorAll: () => [
        { dataset: {}, querySelector: sel => {
          if (sel === ".split-amount") return { value: "60" };
          if (sel === ".split-category") return { value: "" };
          if (sel === ".split-notes") return { value: "no category" };
          return null;
        }},
        { dataset: {}, querySelector: sel => {
          if (sel === ".split-amount") return { value: "40" };
          if (sel === ".split-category") return { value: "5" };
          if (sel === ".split-notes") return { value: "" };
          return null;
        }}
      ]
    };
    elements.set("txSplitRowsContainer", splitContainer);

    const result = transactionPayload();
    assert.equal(result.splits.length, 2);
    assert.equal(result.splits[0].CATEGID, null, "empty category becomes null");
    assert.equal(result.splits[1].CATEGID, 5);
  } finally {
    state.accounts = prev.accounts;
    state.categories = prev.categories;
    state.payees = prev.payees;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("transactionPayload accepts valid splits and clears parent category", async t => {
  const { state } = await import(modulePath("core"));
  const { transactionPayload } = await import(modulePath("transactions"));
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

    element("newTxCode").value = "Withdrawal";
    element("newTxAccount").value = "1";
    element("newTxDestination").value = "";
    element("newTxAmount").value = "100";
    element("newTxStatus").value = "";
    element("newTxNotes").value = "Test split";
    element("newTxDate").value = "2026-01-15";
    element("newTxPayee").value = "-1";
    element("newTxCategory").value = ""; // no parent category

    const splitContainer = {
      querySelectorAll: () => [
        { dataset: {}, querySelector: sel => {
          if (sel === ".split-amount") return { value: "60" };
          if (sel === ".split-category") return { value: "5" };
          if (sel === ".split-notes") return { value: "groceries" };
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
    elements.set("txSplitRowsContainer", splitContainer);

    const result = transactionPayload();
    assert.equal(result.payload.CATEGID, null, "parent category cleared when splits present");
    assert.equal(result.splits.length, 2);
    assert.equal(result.splits[0].CATEGID, 5);
    assert.equal(result.splits[1].CATEGID, 6);
  } finally {
    state.accounts = prev.accounts;
    state.categories = prev.categories;
    state.payees = prev.payees;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

// ─── Batch size limit ──────────────────────────────────────────────────────────

test("assertBatchFits rejects requests exceeding the deployment limit", async () => {
  const { state } = await import(modulePath("core"));
  const { assertBatchFits } = await import(modulePath("batch"));
  const prevLimit = state.batchMaxRequests;
  try {
    state.batchMaxRequests = 10;
    const small = Array.from({ length: 10 }, (_, i) => ({ method: "POST", url: `/api/collections/X/records`, body: { i } }));
    // Exactly at limit — should not throw
    assertBatchFits(small);
    // One over limit — should throw
    const tooMany = [...small, { method: "POST", url: "/api/collections/X/records", body: {} }];
    assert.throws(() => assertBatchFits(tooMany), /Too many operations for a single batch \(11\/10\)/);
  } finally {
    state.batchMaxRequests = prevLimit;
  }
});

test("assertBatchFits skips validation when limit is not yet fetched", async () => {
  const { state } = await import(modulePath("core"));
  const { assertBatchFits } = await import(modulePath("batch"));
  const prevLimit = state.batchMaxRequests;
  try {
    state.batchMaxRequests = 0; // not set (only known during superuser setup)
    const many = Array.from({ length: 1000 }, () => ({ method: "POST", url: "/x", body: {} }));
    // Should NOT throw when limit is unknown
    assertBatchFits(many);
  } finally {
    state.batchMaxRequests = prevLimit;
  }
});

// ─── Duplicate clears split record IDs ─────────────────────────────────────────

test("populateTxSplitRows with clearIds strips record ids from rows", async t => {
  const { state } = await import(modulePath("core"));
  const { populateTxSplitRows } = await import(modulePath("transactions"));
  const prev = { splitTransactions: state.splitTransactions };
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  // Track inserted HTML to verify no recordId is set
  let insertedHtml = "";
  const container = {
    innerHTML: "",
    querySelectorAll: () => [],
    insertAdjacentHTML(position, html) { insertedHtml += html; }
  };
  elements.set("txSplitRowsContainer", container);
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    state.splitTransactions = new Map([["100", [
      { id: "splitrec0001", CATEGID: 5, SPLITTRANSAMOUNT: "60.00", NOTES: "Food" },
      { id: "splitrec0002", CATEGID: 6, SPLITTRANSAMOUNT: "40.00", NOTES: "" }
    ]]]);
    populateTxSplitRows(100, { clearIds: true });
    // Verify that the generated HTML has empty data-record-id (ids cleared)
    assert.doesNotMatch(insertedHtml, /data-record-id="splitrec/);
    // All rows should have empty data-record-id
    assert.match(insertedHtml, /data-record-id=""/);
    // But it should contain the split categories and amounts
    assert.match(insertedHtml, /value="5"/);
    assert.match(insertedHtml, /value="60\.00"/);
  } finally {
    state.splitTransactions = prev.splitTransactions;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("populateTxSplitRows without clearIds preserves record ids", async t => {
  const { state } = await import(modulePath("core"));
  const { populateTxSplitRows } = await import(modulePath("transactions"));
  const prev = { splitTransactions: state.splitTransactions };
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  let insertedHtml = "";
  const container = {
    innerHTML: "",
    querySelectorAll: () => [],
    insertAdjacentHTML(position, html) { insertedHtml += html; }
  };
  elements.set("txSplitRowsContainer", container);
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    state.splitTransactions = new Map([["100", [
      { id: "splitrec0001", CATEGID: 5, SPLITTRANSAMOUNT: "60.00", NOTES: "Food" }
    ]]]);
    populateTxSplitRows(100);
    assert.match(insertedHtml, /data-record-id="splitrec0001"/);
  } finally {
    state.splitTransactions = prev.splitTransactions;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

// ─── Split concurrency check ────────────────────────────────────────────────────

test("checkSplitsUnchanged detects stale splits via mock fetch", async () => {
  const { state } = await import(modulePath("core"));
  const { checkSplitsUnchanged } = await import(modulePath("transactions"));
  const prevMap = state.splitTransactions;
  const prevBase = state.base;
  const prevToken = state.token;
  const prevFetch = globalThis.fetch;
  try {
    state.base = "http://localhost:8090";
    state.token = "test-token";
    // Simulate loaded state: one split
    state.splitTransactions = new Map([["42", [
      { id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" }
    ]]]);
    // Server returns a different count (simulating another device added a split)
    globalThis.fetch = async () => json({
      items: [
        { id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" },
        { id: "rec2", CATEGID: 6, SPLITTRANSAMOUNT: 40, NOTES: "New" }
      ],
      totalItems: 2,
      totalPages: 1
    });
    await assert.rejects(checkSplitsUnchanged(42), /count differs/);
  } finally {
    state.splitTransactions = prevMap;
    state.base = prevBase;
    state.token = prevToken;
    globalThis.fetch = prevFetch;
  }
});

test("checkSplitsUnchanged passes when splits are unchanged", async () => {
  const { state } = await import(modulePath("core"));
  const { checkSplitsUnchanged } = await import(modulePath("transactions"));
  const prevMap = state.splitTransactions;
  const prevBase = state.base;
  const prevToken = state.token;
  const prevFetch = globalThis.fetch;
  try {
    state.base = "http://localhost:8090";
    state.token = "test-token";
    state.splitTransactions = new Map([["42", [
      { id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" }
    ]]]);
    globalThis.fetch = async () => json({
      items: [{ id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" }],
      totalItems: 1,
      totalPages: 1
    });
    // Should resolve without error
    await checkSplitsUnchanged(42);
  } finally {
    state.splitTransactions = prevMap;
    state.base = prevBase;
    state.token = prevToken;
    globalThis.fetch = prevFetch;
  }
});

test("checkSplitsUnchanged distinguishes null CATEGID from 0", async () => {
  const { state } = await import(modulePath("core"));
  const { checkSplitsUnchanged } = await import(modulePath("transactions"));
  const prevMap = state.splitTransactions;
  const prevBase = state.base;
  const prevToken = state.token;
  const prevFetch = globalThis.fetch;
  try {
    state.base = "http://localhost:8090";
    state.token = "test-token";
    // Loaded state has CATEGID: null (no category)
    state.splitTransactions = new Map([["42", [
      { id: "rec1", CATEGID: null, SPLITTRANSAMOUNT: 60, NOTES: "Food" }
    ]]]);
    // Server returns CATEGID: 0 (different representation)
    globalThis.fetch = async () => json({
      items: [{ id: "rec1", CATEGID: 0, SPLITTRANSAMOUNT: 60, NOTES: "Food" }],
      totalItems: 1,
      totalPages: 1
    });
    // Should detect the difference: null !== 0
    await assert.rejects(checkSplitsUnchanged(42), /values differ/);
  } finally {
    state.splitTransactions = prevMap;
    state.base = prevBase;
    state.token = prevToken;
    globalThis.fetch = prevFetch;
  }
});

test("checkSplitsUnchanged treats null and undefined CATEGID as equivalent", async () => {
  const { state } = await import(modulePath("core"));
  const { checkSplitsUnchanged } = await import(modulePath("transactions"));
  const prevMap = state.splitTransactions;
  const prevBase = state.base;
  const prevToken = state.token;
  const prevFetch = globalThis.fetch;
  try {
    state.base = "http://localhost:8090";
    state.token = "test-token";
    // Loaded state has CATEGID: null
    state.splitTransactions = new Map([["42", [
      { id: "rec1", CATEGID: null, SPLITTRANSAMOUNT: 60, NOTES: "Food" }
    ]]]);
    // Server returns CATEGID: undefined (missing field)
    globalThis.fetch = async () => json({
      items: [{ id: "rec1", SPLITTRANSAMOUNT: 60, NOTES: "Food" }],
      totalItems: 1,
      totalPages: 1
    });
    // Should pass: null and undefined are both "no category"
    await checkSplitsUnchanged(42);
  } finally {
    state.splitTransactions = prevMap;
    state.base = prevBase;
    state.token = prevToken;
    globalThis.fetch = prevFetch;
  }
});

test("resetBatchLimit resets batchMaxRequests to 0", async () => {
  const { state } = await import(modulePath("core"));
  const { resetBatchLimit } = await import(modulePath("batch"));
  const prev = state.batchMaxRequests;
  try {
    state.batchMaxRequests = 512;
    resetBatchLimit();
    assert.equal(state.batchMaxRequests, 0);
  } finally {
    state.batchMaxRequests = prev;
  }
});

test("collectTxSplitData rejects non-numeric category value (prevents NaN)", async t => {
  const { collectTxSplitData } = await import(modulePath("transactions"));
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  // Row with a non-integer category value like "abc"
  const badRow = { dataset: {}, querySelector: sel => {
    if (sel === ".split-amount") return { value: "50" };
    if (sel === ".split-category") return { value: "abc" };
    if (sel === ".split-notes") return { value: "" };
    return null;
  }};
  elements.set("txSplitRowsContainer", { querySelectorAll: () => [badRow] });
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    assert.throws(() => collectTxSplitData(), /valid integer ID or empty/);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

// ─── Batch error handling ──────────────────────────────────────────────────────

test("batch API unavailability produces a clear error message", async t => {
  const { runBatch } = await import(modulePath("batch"));
  t.mock.method(globalThis, "fetch", async () => new Response('{"message":"batch API is disabled"}', { status: 400 }));
  await assert.rejects(runBatch([{ method: "POST", url: "/api/collections/X/records", body: {} }]), err => {
    return err.message.includes("batch API is disabled") || err.status === 400;
  });
});

// ─── Split section visible for all transaction types ────────────────────────────

test("split section is visible for all transaction types (no hiding logic)", async () => {
  // Verify that the HTML has the split section without any hidden class initially
  const fs = require("fs");
  const html = fs.readFileSync(require("path").resolve(__dirname, "../../PocketBaseWebApp/index.html"), "utf8");
  const match = html.match(/id="txSplitSection"[^>]*/);
  assert.ok(match, "txSplitSection element exists");
  // The div should not have a 'hidden' class by default
  assert.doesNotMatch(match[0], /class="[^"]*hidden/);
});

// ─── collectTxSplitData edge cases ──────────────────────────────────────────────

test("collectTxSplitData skips completely blank rows", async t => {
  const { state } = await import(modulePath("core"));
  const { collectTxSplitData } = await import(modulePath("transactions"));
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = { value: "", checked: false, disabled: false, textContent: "", innerHTML: "", options: [], classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {} };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  // Container with one blank row and one filled row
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
  elements.set("txSplitRowsContainer", { querySelectorAll: () => [blankRow, filledRow] });
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    const result = collectTxSplitData();
    assert.equal(result.length, 1, "blank rows are skipped");
    assert.equal(result[0].CATEGID, 5);
    assert.equal(result[0]._rawAmount, "50");
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("collectTxSplitData accepts row with amount but no category (MMEX nullable CATEGID)", async t => {
  const { state } = await import(modulePath("core"));
  const { collectTxSplitData } = await import(modulePath("transactions"));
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
  elements.set("txSplitRowsContainer", { querySelectorAll: () => [amountOnlyRow] });
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    const result = collectTxSplitData();
    assert.equal(result.length, 1);
    assert.equal(result[0].CATEGID, null); // empty category value preserved as null
    assert.equal(result[0]._rawAmount, "50");
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("collectTxSplitData rejects row with category but no amount", async t => {
  const { state } = await import(modulePath("core"));
  const { collectTxSplitData } = await import(modulePath("transactions"));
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
  elements.set("txSplitRowsContainer", { querySelectorAll: () => [incompleteRow] });
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  try {
    assert.throws(() => collectTxSplitData(), /Every split row needs an amount/);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

// ─── HTML has split section wrapper ─────────────────────────────────────────────

test("transaction form HTML contains split section wrapper for visibility toggling", async () => {
  const fs = require("fs");
  const html = fs.readFileSync(require("path").resolve(__dirname, "../../PocketBaseWebApp/index.html"), "utf8");
  assert.match(html, /id="txSplitSection"/);
  assert.match(html, /id="addTxSplitRowBtn"/);
  assert.match(html, /id="txSplitRowsContainer"/);
  assert.match(html, /id="txSplitTotal"/);
});