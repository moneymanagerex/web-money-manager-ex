/**
 * Unit tests for src/splits.mjs — shared split logic module.
 *
 * Tests cover:
 *   - sameAmount(): decimal scale comparison with BigInt precision
 *   - splitDetailHtml(): rendering edge cases (empty, invalid amounts, missing categories, mismatch)
 *   - collectSplitData(): DOM row collection and validation
 *   - splitDiffRequests(): CRUD request diff generation for both collections
 *   - splitRowHtml(): HTML generation with category options
 */

import { describe, test, before } from "node:test";
import assert from "node:assert/strict";

const SRC = "../../PocketBaseWebApp/src";
let splits;

before(async () => {
  splits = await import(`${SRC}/splits.mjs`);
});

// ─── sameAmount() ─────────────────────────────────────────────────────────────

describe("sameAmount", () => {
  test("equal values at same scale", () => {
    const a = { units: 100n, scale: 2 };
    const b = { units: 100n, scale: 2 };
    assert.equal(splits.sameAmount(a, b), true);
  });

  test("equal values at different scales (1.00 vs 1.0)", () => {
    const a = { units: 100n, scale: 2 }; // 1.00
    const b = { units: 10n, scale: 1 };  // 1.0
    assert.equal(splits.sameAmount(a, b), true);
  });

  test("equal values at very different scales (1.00 vs 1.000000)", () => {
    const a = { units: 100n, scale: 2 };      // 1.00
    const b = { units: 1000000n, scale: 6 };  // 1.000000
    assert.equal(splits.sameAmount(a, b), true);
  });

  test("unequal values", () => {
    const a = { units: 100n, scale: 2 }; // 1.00
    const b = { units: 101n, scale: 2 }; // 1.01
    assert.equal(splits.sameAmount(a, b), false);
  });

  test("zero vs zero at different scales", () => {
    const a = { units: 0n, scale: 2 };
    const b = { units: 0n, scale: 8 };
    assert.equal(splits.sameAmount(a, b), true);
  });

  test("negative values comparison", () => {
    const a = { units: -50n, scale: 2 }; // -0.50
    const b = { units: -500n, scale: 3 }; // -0.500
    assert.equal(splits.sameAmount(a, b), true);
  });

  test("negative vs positive", () => {
    const a = { units: -50n, scale: 2 }; // -0.50
    const b = { units: 50n, scale: 2 };  // 0.50
    assert.equal(splits.sameAmount(a, b), false);
  });

  test("high precision decimal (0.300000000000000000001)", () => {
    const a = { units: 300000000000000000001n, scale: 21 };
    const b = { units: 300000000000000000001n, scale: 21 };
    assert.equal(splits.sameAmount(a, b), true);
    const c = { units: 3n, scale: 1 }; // 0.3
    assert.equal(splits.sameAmount(a, c), false);
  });
});

// ─── splitDetailHtml() ────────────────────────────────────────────────────────

describe("splitDetailHtml", () => {
  test("returns empty string for null splits", () => {
    assert.equal(splits.splitDetailHtml({ TRANSAMOUNT: "100" }, null), "");
  });

  test("returns empty string for empty splits array", () => {
    assert.equal(splits.splitDetailHtml({ TRANSAMOUNT: "100" }, []), "");
  });

  test("renders single split with matching total", () => {
    const html = splits.splitDetailHtml(
      { TRANSAMOUNT: "50.00" },
      [{ SPLITTRANSID: 1, CATEGID: 5, SPLITTRANSAMOUNT: "50.00", NOTES: "Food" }],
      { categoryById: new Map([["5", { CATEGNAME: "Food" }]]), symbol: "$" }
    );
    assert.match(html, /Food/);
    assert.match(html, /\$50/);
    assert.match(html, /matches the transaction amount/);
    assert.match(html, /Total <strong>\$50<\/strong>/);
  });

  test("reports mismatch when total differs from parent amount", () => {
    const html = splits.splitDetailHtml(
      { TRANSAMOUNT: "100.00" },
      [
        { SPLITTRANSID: 1, CATEGID: 5, SPLITTRANSAMOUNT: "60.00", NOTES: "" },
        { SPLITTRANSID: 2, CATEGID: 6, SPLITTRANSAMOUNT: "50.00", NOTES: "" }
      ],
      { categoryById: new Map(), symbol: "$" }
    );
    assert.match(html, /does not match the transaction amount \(\$100\)/);
    assert.match(html, /Total <strong>\$110<\/strong>/);
  });

  test("handles invalid amounts gracefully", () => {
    const html = splits.splitDetailHtml(
      { TRANSAMOUNT: "100.00" },
      [{ SPLITTRANSID: 1, CATEGID: 5, SPLITTRANSAMOUNT: "abc", NOTES: "" }],
      { categoryById: new Map(), symbol: "$" }
    );
    assert.match(html, /Invalid amount/);
    assert.match(html, /total unavailable \(1 invalid amount\)/);
  });

  test("reports plural for multiple invalid amounts", () => {
    const html = splits.splitDetailHtml(
      { TRANSAMOUNT: "100.00" },
      [
        { SPLITTRANSID: 1, CATEGID: 5, SPLITTRANSAMOUNT: "abc", NOTES: "" },
        { SPLITTRANSID: 2, CATEGID: 6, SPLITTRANSAMOUNT: "xyz", NOTES: "" }
      ],
      { categoryById: new Map(), symbol: "$" }
    );
    assert.match(html, /total unavailable \(2 invalid amounts\)/);
  });

  test("handles missing parent TRANSAMOUNT", () => {
    const html = splits.splitDetailHtml(
      { TRANSAMOUNT: null },
      [{ SPLITTRANSID: 1, CATEGID: 5, SPLITTRANSAMOUNT: "50.00", NOTES: "" }],
      { categoryById: new Map([["5", { CATEGNAME: "Food" }]]), symbol: "$" }
    );
    assert.match(html, /transaction amount unavailable/);
  });

  test("shows missing category label for unknown CATEGID", () => {
    const html = splits.splitDetailHtml(
      { TRANSAMOUNT: "50.00" },
      [{ SPLITTRANSID: 1, CATEGID: 99, SPLITTRANSAMOUNT: "50.00", NOTES: "" }],
      { categoryById: new Map(), symbol: "$" }
    );
    assert.match(html, /Missing category/);
    assert.match(html, /\(99\)/);
  });

  test("shows em-dash for CATEGID=0 (no category)", () => {
    const html = splits.splitDetailHtml(
      { TRANSAMOUNT: "50.00" },
      [{ SPLITTRANSID: 1, CATEGID: 0, SPLITTRANSAMOUNT: "50.00", NOTES: "" }],
      { categoryById: new Map(), symbol: "$" }
    );
    assert.match(html, /—/);
  });

  test("escapes HTML in notes and category names", () => {
    const html = splits.splitDetailHtml(
      { TRANSAMOUNT: "50.00" },
      [{ SPLITTRANSID: 1, CATEGID: 5, SPLITTRANSAMOUNT: "50.00", NOTES: "<script>alert(1)</script>" }],
      { categoryById: new Map([["5", { CATEGNAME: "Food & <drinks>"}]]), symbol: "$" }
    );
    assert.match(html, /&lt;script&gt;/);
    assert.match(html, /Food &amp; &lt;drinks&gt;/);
  });

  test("shows SPLITTRANSID tag when present", () => {
    const html = splits.splitDetailHtml(
      { TRANSAMOUNT: "50.00" },
      [{ SPLITTRANSID: 42, CATEGID: 5, SPLITTRANSAMOUNT: "50.00", NOTES: "" }],
      { categoryById: new Map([["5", { CATEGNAME: "Food" }]]), symbol: "$" }
    );
    assert.match(html, /#42/);
    assert.match(html, /split-id/);
  });

  test("omits SPLITTRANSID tag when null or empty", () => {
    const html = splits.splitDetailHtml(
      { TRANSAMOUNT: "50.00" },
      [{ SPLITTRANSID: null, CATEGID: 5, SPLITTRANSAMOUNT: "50.00", NOTES: "" }],
      { categoryById: new Map([["5", { CATEGNAME: "Food" }]]), symbol: "$" }
    );
    assert.doesNotMatch(html, /split-id/);
  });

  test("handles decimal scale differences correctly (match at different precision)", () => {
    // Parent is 100, splits total to 100.00 — should match
    const html = splits.splitDetailHtml(
      { TRANSAMOUNT: "100" },
      [{ SPLITTRANSID: 1, CATEGID: 5, SPLITTRANSAMOUNT: "100.00", NOTES: "" }],
      { categoryById: new Map([["5", { CATEGNAME: "Cat" }]]), symbol: "" }
    );
    assert.match(html, /matches the transaction amount/);
  });
});

// ─── collectSplitData() ───────────────────────────────────────────────────────

describe("collectSplitData", () => {
  let mockContainer;

  function makeRow({ amount = "", category = "", notes = "", recordId = "" } = {}) {
    return {
      querySelector: (sel) => {
        if (sel === ".split-amount") return { value: amount };
        if (sel === ".split-category") return { value: category };
        if (sel === ".split-notes") return { value: notes };
        return null;
      },
      dataset: { recordId }
    };
  }

  function makeContainer(rows) {
    return {
      querySelectorAll: (sel) => {
        if (sel === ".schedule-split-row") return rows;
        return [];
      }
    };
  }

  test("returns empty array for null container", () => {
    assert.deepEqual(splits.collectSplitData(null), []);
  });

  test("returns empty array for empty container", () => {
    const container = makeContainer([]);
    assert.deepEqual(splits.collectSplitData(container), []);
  });

  test("skips completely blank rows", () => {
    const container = makeContainer([makeRow({ amount: "", category: "", notes: "" })]);
    assert.deepEqual(splits.collectSplitData(container), []);
  });

  test("collects valid row with amount and category", () => {
    const container = makeContainer([
      makeRow({ amount: "50.25", category: "5", notes: "Lunch", recordId: "rec1" })
    ]);
    const result = splits.collectSplitData(container);
    assert.equal(result.length, 1);
    assert.equal(result[0].CATEGID, 5);
    assert.equal(result[0].NOTES, "Lunch");
    assert.equal(result[0].id, "rec1");
    assert.equal(result[0]._rawAmount, "50.25");
  });

  test("accepts row with amount but no category (nullable CATEGID)", () => {
    const container = makeContainer([
      makeRow({ amount: "100", category: "", notes: "" })
    ]);
    const result = splits.collectSplitData(container);
    assert.equal(result.length, 1);
    assert.equal(result[0].CATEGID, null);
  });

  test("rejects row with category but no amount", () => {
    const container = makeContainer([
      makeRow({ amount: "", category: "5", notes: "" })
    ]);
    assert.throws(() => splits.collectSplitData(container), /Every split row needs an amount/);
  });

  test("rejects row with only notes", () => {
    const container = makeContainer([
      makeRow({ amount: "", category: "", notes: "orphan note" })
    ]);
    assert.throws(() => splits.collectSplitData(container), /only notes is incomplete/);
  });

  test("rejects non-integer category value", () => {
    const container = makeContainer([
      makeRow({ amount: "50", category: "abc", notes: "" })
    ]);
    assert.throws(() => splits.collectSplitData(container), /valid integer ID or empty/);
  });

  test("rejects amount that loses precision as JS number", () => {
    const container = makeContainer([
      makeRow({ amount: "0.123456789012345678901", category: "", notes: "" })
    ]);
    // parseStoredNumber should throw for precision loss
    assert.throws(() => splits.collectSplitData(container));
  });

  test("collects multiple rows correctly", () => {
    const container = makeContainer([
      makeRow({ amount: "60", category: "5", notes: "Food", recordId: "r1" }),
      makeRow({ amount: "40", category: "6", notes: "Fun", recordId: "r2" })
    ]);
    const result = splits.collectSplitData(container);
    assert.equal(result.length, 2);
    assert.equal(result[0].CATEGID, 5);
    assert.equal(result[1].CATEGID, 6);
  });

  test("handles missing recordId (new rows)", () => {
    const container = makeContainer([
      makeRow({ amount: "50", category: "", notes: "" })
    ]);
    const result = splits.collectSplitData(container);
    assert.equal(result[0].id, null);
  });
});

// ─── splitDiffRequests() ──────────────────────────────────────────────────────

describe("splitDiffRequests", () => {
  test("generates POST for new splits", () => {
    const desired = [
      { id: null, CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" },
      { id: null, CATEGID: 6, SPLITTRANSAMOUNT: 40, NOTES: "" }
    ];
    const requests = splits.splitDiffRequests([], desired, 42, "SPLITTRANSACTIONS_V1");
    assert.equal(requests.length, 2);
    assert.equal(requests[0].method, "POST");
    assert.match(requests[0].url, /SPLITTRANSACTIONS_V1\/records$/);
    assert.equal(requests[0].body.TRANSID, 42);
    assert.ok(requests[0].body.SPLITTRANSID);
    assert.notEqual(requests[0].body.SPLITTRANSID, requests[1].body.SPLITTRANSID);
  });

  test("generates PATCH for changed existing splits", () => {
    const original = [{ id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" }];
    const desired = [{ id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 70, NOTES: "Food" }];
    const requests = splits.splitDiffRequests(original, desired, 42, "SPLITTRANSACTIONS_V1");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "PATCH");
    assert.match(requests[0].url, /SPLITTRANSACTIONS_V1\/records\/rec1/);
    assert.equal(requests[0].body.SPLITTRANSAMOUNT, 70);
  });

  test("skips unchanged existing splits", () => {
    const original = [{ id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" }];
    const desired = [{ id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "Food" }];
    const requests = splits.splitDiffRequests(original, desired, 42, "SPLITTRANSACTIONS_V1");
    assert.equal(requests.length, 0);
  });

  test("generates DELETE for removed splits", () => {
    const original = [
      { id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "" },
      { id: "rec2", CATEGID: 6, SPLITTRANSAMOUNT: 40, NOTES: "" }
    ];
    const desired = [{ id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "" }];
    const requests = splits.splitDiffRequests(original, desired, 42, "SPLITTRANSACTIONS_V1");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "DELETE");
    assert.match(requests[0].url, /SPLITTRANSACTIONS_V1\/records\/rec2/);
  });

  test("handles empty original (all new)", () => {
    const desired = [{ id: null, CATEGID: 5, SPLITTRANSAMOUNT: 100, NOTES: "" }];
    const requests = splits.splitDiffRequests([], desired, 42, "BUDGETSPLITTRANSACTIONS_V1");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.match(requests[0].url, /BUDGETSPLITTRANSACTIONS_V1/);
  });

  test("handles removing all splits", () => {
    const original = [{ id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 100, NOTES: "" }];
    const requests = splits.splitDiffRequests(original, [], 42, "SPLITTRANSACTIONS_V1");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "DELETE");
  });

  test("uses correct collection for budget splits", () => {
    const desired = [{ id: null, CATEGID: 5, SPLITTRANSAMOUNT: 50, NOTES: "" }];
    const requests = splits.splitDiffRequests([], desired, 99, "BUDGETSPLITTRANSACTIONS_V1");
    assert.match(requests[0].url, /BUDGETSPLITTRANSACTIONS_V1\/records$/);
    assert.equal(requests[0].body.TRANSID, 99);
  });

  test("detects CATEGID change (null to value)", () => {
    const original = [{ id: "rec1", CATEGID: null, SPLITTRANSAMOUNT: 50, NOTES: "" }];
    const desired = [{ id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 50, NOTES: "" }];
    const requests = splits.splitDiffRequests(original, desired, 42, "SPLITTRANSACTIONS_V1");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "PATCH");
  });

  test("detects NOTES change", () => {
    const original = [{ id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 50, NOTES: "old" }];
    const desired = [{ id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 50, NOTES: "new" }];
    const requests = splits.splitDiffRequests(original, desired, 42, "SPLITTRANSACTIONS_V1");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "PATCH");
    assert.equal(requests[0].body.NOTES, "new");
  });

  test("mixed operations: patch + post + delete", () => {
    const original = [
      { id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 60, NOTES: "" },
      { id: "rec2", CATEGID: 6, SPLITTRANSAMOUNT: 40, NOTES: "" }
    ];
    const desired = [
      { id: "rec1", CATEGID: 5, SPLITTRANSAMOUNT: 70, NOTES: "changed" }, // PATCH
      { id: null, CATEGID: 7, SPLITTRANSAMOUNT: 30, NOTES: "new" }        // POST (rec2 deleted)
    ];
    const requests = splits.splitDiffRequests(original, desired, 42, "SPLITTRANSACTIONS_V1");
    assert.equal(requests.length, 3);
    const methods = requests.map(r => r.method);
    assert.ok(methods.includes("PATCH"));
    assert.ok(methods.includes("POST"));
    assert.ok(methods.includes("DELETE"));
  });
});

// ─── splitRowHtml() ───────────────────────────────────────────────────────────

describe("splitRowHtml", () => {
  const categories = [
    { CATEGID: 5, CATEGNAME: "Food & Dining" },
    { CATEGID: 6, CATEGNAME: "Entertainment" }
  ];

  test("generates valid HTML for empty split", () => {
    const { html, nextCounter } = splits.splitRowHtml({}, { counter: 1, idPrefix: "tx-split-", categories });
    assert.match(html, /data-split-id="tx-split-1"/);
    assert.match(html, /data-record-id=""/);
    assert.match(html, /class="schedule-split-row"/);
    assert.match(html, /split-category/);
    assert.match(html, /split-amount/);
    assert.match(html, /split-notes/);
    assert.equal(nextCounter, 1);
  });

  test("includes category options from categories array", () => {
    const { html } = splits.splitRowHtml({}, { counter: 1, idPrefix: "split-row-", categories });
    assert.match(html, /value="5".*Food &amp; Dining/);
    assert.match(html, /value="6".*Entertainment/);
  });

  test("selects the correct category when split has CATEGID", () => {
    const { html } = splits.splitRowHtml(
      { CATEGID: 5 },
      { counter: 2, idPrefix: "tx-split-", categories }
    );
    assert.match(html, /value="5" selected/);
  });

  test("shows missing category option for unknown CATEGID", () => {
    const { html } = splits.splitRowHtml(
      { CATEGID: 99 },
      { counter: 3, idPrefix: "split-row-", categories }
    );
    assert.match(html, /Missing category \(99\)/);
    assert.match(html, /value="99" selected/);
  });

  test("preserves record id in data attribute", () => {
    const { html } = splits.splitRowHtml(
      { id: "abc123" },
      { counter: 4, idPrefix: "tx-split-", categories }
    );
    assert.match(html, /data-record-id="abc123"/);
  });

  test("uses custom id prefix", () => {
    const { html } = splits.splitRowHtml({}, { counter: 5, idPrefix: "custom-", categories });
    assert.match(html, /data-split-id="custom-5"/);
  });

  test("handles empty categories array", () => {
    const { html } = splits.splitRowHtml(
      { CATEGID: 5 },
      { counter: 6, idPrefix: "tx-split-", categories: [] }
    );
    // Should show missing category since no match found
    assert.match(html, /Missing category \(5\)/);
  });

  test("escapes amount value", () => {
    const { html } = splits.splitRowHtml(
      { SPLITTRANSAMOUNT: "50.00" },
      { counter: 7, idPrefix: "tx-split-", categories }
    );
    assert.match(html, /value="50\.00"/);
  });

  test("preserves notes value", () => {
    const { html } = splits.splitRowHtml(
      { NOTES: 'Test "notes"' },
      { counter: 8, idPrefix: "tx-split-", categories }
    );
    assert.match(html, /Test &quot;notes&quot;/);
  });
});