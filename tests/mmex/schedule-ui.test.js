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
