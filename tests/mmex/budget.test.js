const test = require("node:test");
const assert = require("node:assert/strict");

test("annualAmount follows MMEX budget period frequencies", async () => {
  const { annualAmount } = await import("../../PocketBaseWebApp/src/budget.mjs");
  assert.equal(annualAmount({ PERIOD: "Monthly", AMOUNT: 10 }), 120);
  assert.equal(annualAmount({ PERIOD: "Bi-Weekly", AMOUNT: 5 }), 130);
  assert.equal(annualAmount({ PERIOD: "Quarterly", AMOUNT: 20 }), 80);
  assert.equal(annualAmount({ PERIOD: "Yearly", AMOUNT: 90 }), 90);
  assert.equal(annualAmount({ PERIOD: "None", AMOUNT: 90 }), 0);
});
