const test = require("node:test");
const assert = require("node:assert/strict");

const modulePath = name => `../../PocketBaseWebApp/src/${name}.mjs`;

// --- toBase conversion tests ---

test("toBase multiplies by BASECONVRATE (1 foreign = rate base)", async t => {
  const { state } = await import(modulePath("core"));
  const { toBase } = await import(modulePath("currencies"));
  const previous = state.baseCurrencyInfo;
  state.baseCurrencyInfo = [{ INFONAME: "BASECURRENCYID", INFOVALUE: 10 }];
  try {
    // USD is the base currency (rate = 1), so amounts pass through unchanged.
    const usd = { CURRENCYID: 10, CURRENCYNAME: "USD", BASECONVRATE: 1 };
    assert.equal(toBase(100, usd), 100);
    assert.equal(toBase(42.5, usd), 42.5);

    // EUR with BASECONVRATE = 1.08 means 1 EUR = 1.08 USD.
    const eur = { CURRENCYID: 20, CURRENCYNAME: "EUR", BASECONVRATE: 1.08 };
    assert.equal(toBase(100, eur), 108);
    assert.equal(toBase(50, eur), 54);

    // GBP with BASECONVRATE = 1.27 means 1 GBP = 1.27 USD.
    const gbp = { CURRENCYID: 30, CURRENCYNAME: "GBP", BASECONVRATE: 1.27 };
    assert.equal(toBase(100, gbp), 127);
    assert.ok(Math.abs(toBase(79.37, gbp) - 100.7999) < 0.0001);
  } finally {
    state.baseCurrencyInfo = previous;
  }
});

test("toBase returns NaN for invalid inputs", async t => {
  const { state } = await import(modulePath("core"));
  const { toBase } = await import(modulePath("currencies"));
  const previous = state.baseCurrencyInfo;
  state.baseCurrencyInfo = [{ INFONAME: "BASECURRENCYID", INFOVALUE: 10 }];
  try {
    const eur = { CURRENCYID: 20, CURRENCYNAME: "EUR", BASECONVRATE: 1.08 };
    // Zero rate means conversion is impossible.
    const zeroRate = { CURRENCYID: 40, CURRENCYNAME: "XYZ", BASECONVRATE: 0 };
    assert.ok(Number.isNaN(toBase(100, zeroRate)));
    // Missing rate defaults to 0 → NaN.
    const noRate = { CURRENCYID: 50, CURRENCYNAME: "ABC" };
    assert.ok(Number.isNaN(toBase(100, noRate)));
    // Non-finite value.
    assert.ok(Number.isNaN(toBase(Infinity, eur)));
    assert.ok(Number.isNaN(toBase(NaN, eur)));
    // Null currency.
    assert.ok(Number.isNaN(toBase(100, null)));
  } finally {
    state.baseCurrencyInfo = previous;
  }
});

test("toBase passes through when no base currency is set", async t => {
  const { state } = await import(modulePath("core"));
  const { toBase } = await import(modulePath("currencies"));
  const previous = state.baseCurrencyInfo;
  state.baseCurrencyInfo = [];
  try {
    const eur = { CURRENCYID: 20, CURRENCYNAME: "EUR", BASECONVRATE: 1.08 };
    // Without a base currency, no conversion is possible — value passes through.
    assert.equal(toBase(100, eur), 100);
  } finally {
    state.baseCurrencyInfo = previous;
  }
});

test("toBase returns the value unchanged for the base currency itself", async t => {
  const { state } = await import(modulePath("core"));
  const { toBase } = await import(modulePath("currencies"));
  const previous = state.baseCurrencyInfo;
  state.baseCurrencyInfo = [{ INFONAME: "BASECURRENCYID", INFOVALUE: 10 }];
  try {
    // Even if the base currency has a non-1 rate (shouldn't happen, but defensive).
    const fakeBase = { CURRENCYID: 10, CURRENCYNAME: "USD", BASECONVRATE: 5 };
    assert.equal(toBase(100, fakeBase), 100);
  } finally {
    state.baseCurrencyInfo = previous;
  }
});

// --- Reciprocal direction: converting from base to foreign ---

test("base-to-foreign conversion uses reciprocal of BASECONVRATE", async t => {
  const { state } = await import(modulePath("core"));
  const { toBase } = await import(modulePath("currencies"));
  const previous = state.baseCurrencyInfo;
  state.baseCurrencyInfo = [{ INFONAME: "BASECURRENCYID", INFOVALUE: 10 }];
  try {
    // EUR with BASECONVRATE = 1.08 means 1 EUR = 1.08 USD.
    // To convert USD → EUR: amount / BASECONVRATE
    const eurRate = 1.08;
    const usdAmount = 108; // 108 USD
    const eurAmount = usdAmount / eurRate; // 100 EUR
    assert.ok(Math.abs(eurAmount - 100) < 0.0001);

    // Verify the forward direction: 100 EUR * 1.08 = 108 USD via toBase.
    const eur = { CURRENCYID: 20, CURRENCYNAME: "EUR", BASECONVRATE: 1.08 };
    assert.equal(toBase(100, eur), 108);
  } finally {
    state.baseCurrencyInfo = previous;
  }
});

// --- filteredNetBase integration test with correct direction ---

test("filteredNetBase uses multiplication (BASECONVRATE = base per foreign)", async t => {
  const { state } = await import(modulePath("core"));
  const { filteredNetBase } = await import(modulePath("transactions"));
  const previous = state.baseCurrencyInfo;
  state.baseCurrencyInfo = [{ INFONAME: "BASECURRENCYID", INFOVALUE: 10 }];
  try {
    const accounts = [
      { ACCOUNTID: 1, CURRENCYID: 10 },
      { ACCOUNTID: 2, CURRENCYID: 20 }
    ];
    const currencies = [
      { CURRENCYID: 10, CURRENCYNAME: "USD", BASECONVRATE: 1 },
      { CURRENCYID: 20, CURRENCYNAME: "EUR", BASECONVRATE: 1.08 }
    ];
    const transactions = [
      // 100 USD deposit in base currency account → +100 base
      { TRANSID: 1, TRANSCODE: "Deposit", STATUS: "", ACCOUNTID: 1, TRANSAMOUNT: 100, TRANSDATE: "2025-01-10", DELETEDTIME: "" },
      // 50 EUR withdrawal → -50 * 1.08 = -54 base
      { TRANSID: 2, TRANSCODE: "Withdrawal", STATUS: "", ACCOUNTID: 2, TRANSAMOUNT: 50, TRANSDATE: "2025-01-11", DELETEDTIME: "" }
    ];
    // Net = 100 - 54 = 46
    assert.equal(filteredNetBase(transactions, accounts, currencies, "2025-06-01"), 46);
  } finally {
    state.baseCurrencyInfo = previous;
  }
});

// --- Currency table display direction ---

test("currency table displays rate as '1 foreign = rate base'", async t => {
  const { state } = await import(modulePath("core"));
  const previousDocument = globalThis.document;
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      const el = {
        value: "", checked: false, disabled: false, textContent: "", className: "",
        options: [], _innerHTML: "",
        addEventListener() {},
        get innerHTML() { return this._innerHTML; },
        set innerHTML(html) { this._innerHTML = html; }
      };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  globalThis.document = { getElementById: element, querySelectorAll: () => [] };
  const previous = {
    currencies: state.currencies,
    baseCurrencyInfo: state.baseCurrencyInfo
  };
  try {
    state.baseCurrencyInfo = [{ INFONAME: "BASECURRENCYID", INFOVALUE: 10 }];
    state.currencies = [
      { CURRENCYID: 10, CURRENCYNAME: "US Dollar", CURRENCY_SYMBOL: "$", BASECONVRATE: 1 },
      { CURRENCYID: 20, CURRENCYNAME: "Euro", CURRENCY_SYMBOL: "€", BASECONVRATE: 1.08 }
    ];
    // Import and call renderCurrencies to populate the table
    const { renderCurrencies } = await import(modulePath("currencies"));
    renderCurrencies();
    const body = element("currenciesBody").innerHTML;
    // The rate column should show "1 € = 1.08 $" (foreign = rate base)
    assert.match(body, /1 € = 1\.08 \$|1 EUR = 1\.08/);
  } finally {
    state.currencies = previous.currencies;
    state.baseCurrencyInfo = previous.baseCurrencyInfo;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});