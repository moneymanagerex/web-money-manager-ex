/**
 * Tests for PocketMMEX Reports module.
 *
 * Verifies CSV sanitization and formatting (pure functions, no state dependency).
 */

const test = require("node:test");
const assert = require("node:assert/strict");

// Import pure functions from report-format.mjs
const { sanitizeCsvField, generateCsv } = require("../../PocketBaseWebApp/src/report-format.mjs");

test("sanitizeCsvField prevents formula injection", () => {
  assert.equal(sanitizeCsvField("=CMD()"), "'=CMD()");
  assert.equal(sanitizeCsvField("+123"), "'+123");
  assert.equal(sanitizeCsvField("-123"), "'-123");
  assert.equal(sanitizeCsvField("@SUM()"), "'@SUM()");
  assert.equal(sanitizeCsvField("\ttab"), "'\ttab");
  assert.equal(sanitizeCsvField("\rcarriage"), "'\rcarriage");
  assert.equal(sanitizeCsvField("normal"), "normal");
  assert.equal(sanitizeCsvField("123"), "123");
});

test("sanitizeCsvField escapes double quotes", () => {
  assert.equal(sanitizeCsvField('has"quotes'), 'has""quotes');
  assert.equal(sanitizeCsvField('start"end'), 'start""end');
});

test("sanitizeCsvField handles null/undefined", () => {
  assert.equal(sanitizeCsvField(null), "");
  assert.equal(sanitizeCsvField(undefined), "");
  assert.equal(sanitizeCsvField(""), "");
});

test("generateCsv produces valid CSV with escaped fields", () => {
  const columns = [
    { key: "name", label: "Name" },
    { key: "amount", label: "Amount" }
  ];
  const rows = [
    { name: "Test", amount: 100 },
    { name: "=Formula", amount: 200 },
    { name: 'Quote"test', amount: 300 }
  ];
  const csv = generateCsv(columns, rows);

  // Check header
  assert.ok(csv.startsWith('"Name","Amount"'));

  // Check normal row
  assert.ok(csv.includes('"Test","100"'));

  // Check formula injection is escaped
  assert.ok(csv.includes('"\'=Formula","200"'));

  // Check quote escaping
  assert.ok(csv.includes('"Quote""test","300"'));
});

test("generateCsv handles empty rows", () => {
  const columns = [{ key: "id", label: "ID" }];
  const rows = [];
  const csv = generateCsv(columns, rows);
  assert.equal(csv, '"ID"\n');
});

test("generateCsv applies formatters", () => {
  const columns = [
    { key: "name", label: "Name" },
    { key: "amount", label: "Amount" }
  ];
  const rows = [
    { name: "Test", amount: 1234.5 }
  ];
  const csv = generateCsv(columns, rows, {
    formatters: {
      amount: v => v.toFixed(2)
    }
  });
  assert.ok(csv.includes('"Test","1234.50"'));
});

test("generateCsv escapes column labels", () => {
  const columns = [
    { key: "name", label: "=Name" }
  ];
  const rows = [{ name: "value" }];
  const csv = generateCsv(columns, rows);
  // Column label starting with = should be escaped
  assert.ok(csv.includes("'=Name"));
});