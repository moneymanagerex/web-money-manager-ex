const test = require("node:test");
const assert = require("node:assert/strict");

const modulePath = name => `../../PocketBaseWebApp/src/${name}.mjs`;

test("resolveTransactionDisplay identifies stock buy transactions", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 100,
    TRANSCODE: "Withdrawal",
    TRANSAMOUNT: 1000,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map([["100", [
      { CHECKINGACCOUNTID: 100, LINKTYPE: "Stock", LINKRECORDID: 500 }
    ]]]),
    shareInfoByTransaction: new Map([["100", {
      CHECKINGACCOUNTID: 100,
      SHARENUMBER: 10,
      SHAREPRICE: 95,
      SHARECOMMISSION: 50
    }]]),
    stocks: new Map([["500", {
      STOCKID: 500,
      STOCKNAME: "Apple Inc",
      SYMBOL: "AAPL"
    }]]),
    assets: new Map()
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  assert.equal(result.displayType, "Buy");
  assert.equal(result.cssClass, "type-withdrawal");
  assert.equal(result.context, "AAPL");
  assert.equal(result.underlyingType, "Withdrawal");
});

test("resolveTransactionDisplay identifies stock sell transactions", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 101,
    TRANSCODE: "Deposit",
    TRANSAMOUNT: 950,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map([["101", [
      { CHECKINGACCOUNTID: 101, LINKTYPE: "Stock", LINKRECORDID: 500 }
    ]]]),
    shareInfoByTransaction: new Map([["101", {
      CHECKINGACCOUNTID: 101,
      SHARENUMBER: -5,
      SHAREPRICE: 100,
      SHARECOMMISSION: 50
    }]]),
    stocks: new Map([["500", {
      STOCKID: 500,
      STOCKNAME: "Apple Inc",
      SYMBOL: "AAPL"
    }]]),
    assets: new Map()
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  assert.equal(result.displayType, "Sell");
  assert.equal(result.cssClass, "type-deposit");
  assert.equal(result.context, "AAPL");
  assert.equal(result.underlyingType, "Deposit");
});

test("resolveTransactionDisplay handles legacy stock transactions without SHAREINFO", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 102,
    TRANSCODE: "Withdrawal",
    TRANSAMOUNT: 500,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map([["102", [
      { CHECKINGACCOUNTID: 102, LINKTYPE: "Stock", LINKRECORDID: 501 }
    ]]]),
    shareInfoByTransaction: new Map(), // No share info
    stocks: new Map([["501", {
      STOCKID: 501,
      STOCKNAME: "Tesla",
      SYMBOL: "TSLA"
    }]]),
    assets: new Map()
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  // Legacy transactions fall back to TRANSCODE hint
  assert.equal(result.displayType, "Stock Purchase");
  assert.equal(result.cssClass, "type-withdrawal");
  assert.match(result.context, /TSLA/);
  assert.match(result.context, /no trade details/i);
  assert.equal(result.underlyingType, "Withdrawal");
});

test("resolveTransactionDisplay preserves non-cash stock-linked types without trade details", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  const transaction = { TRANSID: 116, TRANSCODE: "Transfer", ACCOUNTID: 1, TOACCOUNTID: 2 };
  const indexes = {
    linksByTransaction: new Map([["116", [{ CHECKINGACCOUNTID: 116, LINKTYPE: "Stock", LINKRECORDID: 501 }]]]),
    stocks: new Map([["501", { STOCKID: 501, SYMBOL: "TSLA" }]])
  };
  assert.equal(resolveTransactionDisplay(transaction, indexes).displayType, "Transfer");
});

test("resolveTransactionDisplay preserves raw type when SHARENUMBER is invalid", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  const transaction = { TRANSID: 117, TRANSCODE: "Withdrawal" };
  const indexes = {
    linksByTransaction: new Map([["117", [{ CHECKINGACCOUNTID: 117, LINKTYPE: "Stock", LINKRECORDID: 501 }]]]),
    shareInfoByTransaction: new Map([["117", { SHARENUMBER: "invalid" }]])
  };
  assert.equal(resolveTransactionDisplay(transaction, indexes).displayType, "Withdrawal");
});

test("resolveTransactionDisplay identifies asset Acquire transactions", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 103,
    TRANSCODE: "Withdrawal",
    TRANSAMOUNT: 50000,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map([["103", [
      { CHECKINGACCOUNTID: 103, LINKTYPE: "Asset", LINKRECORDID: 200 }
    ]]]),
    shareInfoByTransaction: new Map(),
    stocks: new Map(),
    assets: new Map([["200", {
      ASSETID: 200,
      ASSETNAME: "House"
    }]])
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  assert.equal(result.displayType, "Acquire");
  assert.equal(result.cssClass, "type-withdrawal");
  assert.equal(result.context, "House");
  assert.equal(result.underlyingType, "Withdrawal");
});

test("resolveTransactionDisplay identifies asset Dispose transactions", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 104,
    TRANSCODE: "Deposit",
    TRANSAMOUNT: 60000,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map([["104", [
      { CHECKINGACCOUNTID: 104, LINKTYPE: "Asset", LINKRECORDID: 200 }
    ]]]),
    shareInfoByTransaction: new Map(),
    stocks: new Map(),
    assets: new Map([["200", {
      ASSETID: 200,
      ASSETNAME: "House"
    }]])
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  assert.equal(result.displayType, "Dispose");
  assert.equal(result.cssClass, "type-deposit");
  assert.equal(result.context, "House");
  assert.equal(result.underlyingType, "Deposit");
});

test("resolveTransactionDisplay identifies asset revaluation (self-transfer)", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 105,
    TRANSCODE: "Transfer",
    ACCOUNTID: 1,
    TOACCOUNTID: 1, // Same account = self-transfer
    TRANSAMOUNT: 55000
  };
  
  const indexes = {
    linksByTransaction: new Map([["105", [
      { CHECKINGACCOUNTID: 105, LINKTYPE: "Asset", LINKRECORDID: 200 }
    ]]]),
    shareInfoByTransaction: new Map(),
    stocks: new Map(),
    assets: new Map([["200", {
      ASSETID: 200,
      ASSETNAME: "House"
    }]])
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  assert.equal(result.displayType, "Reval");
  assert.equal(result.cssClass, "type-other");
  assert.equal(result.context, "House");
  assert.equal(result.underlyingType, "Transfer");
});

test("resolveTransactionDisplay falls back to TRANSCODE for ordinary transactions", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 106,
    TRANSCODE: "Deposit",
    TRANSAMOUNT: 2500,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map(), // No links
    shareInfoByTransaction: new Map(),
    stocks: new Map(),
    assets: new Map()
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  assert.equal(result.displayType, "Deposit");
  assert.equal(result.cssClass, "type-deposit");
  assert.equal(result.context, null);
  assert.equal(result.underlyingType, "Deposit");
});

test("resolveTransactionDisplay falls back for withdrawal without links", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 107,
    TRANSCODE: "Withdrawal",
    TRANSAMOUNT: 150,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map(),
    shareInfoByTransaction: new Map(),
    stocks: new Map(),
    assets: new Map()
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  assert.equal(result.displayType, "Withdrawal");
  assert.equal(result.cssClass, "type-withdrawal");
  assert.equal(result.context, null);
  assert.equal(result.underlyingType, "Withdrawal");
});

test("resolveTransactionDisplay falls back for transfer without links", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 108,
    TRANSCODE: "Transfer",
    ACCOUNTID: 1,
    TOACCOUNTID: 2,
    TRANSAMOUNT: 500
  };
  
  const indexes = {
    linksByTransaction: new Map(),
    shareInfoByTransaction: new Map(),
    stocks: new Map(),
    assets: new Map()
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  assert.equal(result.displayType, "Transfer");
  assert.equal(result.cssClass, "type-transfer");
  assert.equal(result.context, null);
  assert.equal(result.underlyingType, "Transfer");
});

test("resolveTransactionDisplay handles multiple links safely", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 109,
    TRANSCODE: "Withdrawal",
    TRANSAMOUNT: 1000,
    ACCOUNTID: 1
  };
  
  // Multiple links: one stock, one asset - should not arbitrarily pick one
  const indexes = {
    linksByTransaction: new Map([["109", [
      { CHECKINGACCOUNTID: 109, LINKTYPE: "Stock", LINKRECORDID: 500 },
      { CHECKINGACCOUNTID: 109, LINKTYPE: "Asset", LINKRECORDID: 200 }
    ]]]),
    shareInfoByTransaction: new Map([["109", {
      CHECKINGACCOUNTID: 109,
      SHARENUMBER: 10,
      SHAREPRICE: 95,
      SHARECOMMISSION: 50
    }]]),
    stocks: new Map([["500", {
      STOCKID: 500,
      STOCKNAME: "Apple Inc",
      SYMBOL: "AAPL"
    }]]),
    assets: new Map([["200", {
      ASSETID: 200,
      ASSETNAME: "Car"
    }]])
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  // When stock link is present, it takes priority (checked first)
  assert.equal(result.displayType, "Buy");
  assert.equal(result.context, "AAPL");
});

test("resolveTransactionDisplay handles missing stock reference gracefully", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 110,
    TRANSCODE: "Withdrawal",
    TRANSAMOUNT: 1000,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map([["110", [
      { CHECKINGACCOUNTID: 110, LINKTYPE: "Stock", LINKRECORDID: 999 } // Non-existent stock
    ]]]),
    shareInfoByTransaction: new Map([["110", {
      CHECKINGACCOUNTID: 110,
      SHARENUMBER: 10,
      SHAREPRICE: 95,
      SHARECOMMISSION: 50
    }]]),
    stocks: new Map(), // Stock not found
    assets: new Map()
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  // Should still identify as Buy even if stock name not available
  assert.equal(result.displayType, "Buy");
  assert.equal(result.context, null); // No symbol available
});

test("resolveTransactionDisplay handles zero share movement (corporate action)", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 111,
    TRANSCODE: "Deposit",
    TRANSAMOUNT: 0,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map([["111", [
      { CHECKINGACCOUNTID: 111, LINKTYPE: "Stock", LINKRECORDID: 500 }
    ]]]),
    shareInfoByTransaction: new Map([["111", {
      CHECKINGACCOUNTID: 111,
      SHARENUMBER: 0, // Zero shares moved - stock split, dividend, etc.
      SHAREPRICE: 0,
      SHARECOMMISSION: 0
    }]]),
    stocks: new Map([["500", {
      STOCKID: 500,
      STOCKNAME: "Apple Inc",
      SYMBOL: "AAPL"
    }]]),
    assets: new Map()
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  assert.equal(result.displayType, "Stock Adjustment");
  assert.equal(result.cssClass, "type-other");
  assert.equal(result.context, "AAPL");
});

test("buildTransactionDisplayIndexes creates correct lookup maps", async () => {
  const { buildTransactionDisplayIndexes } = await import(modulePath("transaction-display"));
  
  const links = [
    { CHECKINGACCOUNTID: 100, LINKTYPE: "Stock", LINKRECORDID: 500 },
    { CHECKINGACCOUNTID: 101, LINKTYPE: "Asset", LINKRECORDID: 200 },
    { CHECKINGACCOUNTID: 100, LINKTYPE: "Stock", LINKRECORDID: 501 }
  ];
  
  const shareInfo = [
    { CHECKINGACCOUNTID: 100, SHARENUMBER: 10 },
    { CHECKINGACCOUNTID: 101, SHARENUMBER: -5 }
  ];
  
  const stocks = [
    { STOCKID: 500, SYMBOL: "AAPL" },
    { STOCKID: 501, SYMBOL: "TSLA" }
  ];
  
  const assets = [
    { ASSETID: 200, ASSETNAME: "House" }
  ];
  
  const indexes = buildTransactionDisplayIndexes(links, shareInfo, stocks, assets);
  
  // Check links are grouped by transaction
  assert.equal(indexes.linksByTransaction.get("100").length, 2);
  assert.equal(indexes.linksByTransaction.get("101").length, 1);
  
  // Check share info is indexed
  assert.equal(indexes.shareInfoByTransaction.get("100").SHARENUMBER, 10);
  assert.equal(indexes.shareInfoByTransaction.get("101").SHARENUMBER, -5);
  
  // Check stocks are indexed by STOCKID
  assert.equal(indexes.stocks.get("500").SYMBOL, "AAPL");
  assert.equal(indexes.stocks.get("501").SYMBOL, "TSLA");
  
  // Check assets are indexed by ASSETID
  assert.equal(indexes.assets.get("200").ASSETNAME, "House");
});

test("resolveTransactionDisplay does not misclassify dividends or interest", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  // Dividend deposit with no stock link should remain as Deposit
  const dividendTransaction = {
    TRANSID: 112,
    TRANSCODE: "Deposit",
    TRANSAMOUNT: 50,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map(), // No links - just a regular deposit
    shareInfoByTransaction: new Map(),
    stocks: new Map(),
    assets: new Map()
  };
  
  const result = resolveTransactionDisplay(dividendTransaction, indexes);
  
  // Should remain as Deposit, not be classified as stock activity
  assert.equal(result.displayType, "Deposit");
  assert.equal(result.cssClass, "type-deposit");
});

test("resolveTransactionDisplay handles brokerage fee withdrawal correctly", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  // Brokerage fee withdrawal with no stock link
  const feeTransaction = {
    TRANSID: 113,
    TRANSCODE: "Withdrawal",
    TRANSAMOUNT: 9.99,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map(), // No link - just a fee
    shareInfoByTransaction: new Map(),
    stocks: new Map(),
    assets: new Map()
  };
  
  const result = resolveTransactionDisplay(feeTransaction, indexes);
  
  // Should remain as Withdrawal
  assert.equal(result.displayType, "Withdrawal");
  assert.equal(result.cssClass, "type-withdrawal");
});

test("resolveTransactionDisplay uses stock name when symbol is not available", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 114,
    TRANSCODE: "Withdrawal",
    TRANSAMOUNT: 1000,
    ACCOUNTID: 1
  };
  
  const indexes = {
    linksByTransaction: new Map([["114", [
      { CHECKINGACCOUNTID: 114, LINKTYPE: "Stock", LINKRECORDID: 502 }
    ]]]),
    shareInfoByTransaction: new Map([["114", {
      CHECKINGACCOUNTID: 114,
      SHARENUMBER: 10,
      SHAREPRICE: 95,
      SHARECOMMISSION: 50
    }]]),
    stocks: new Map([["502", {
      STOCKID: 502,
      STOCKNAME: "Some Company",
      SYMBOL: "" // No symbol
    }]]),
    assets: new Map()
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  assert.equal(result.displayType, "Buy");
  // Should fall back to stock name when symbol is empty
  assert.equal(result.context, "Some Company");
});

test("resolveTransactionDisplay handles asset transfer to different account", async () => {
  const { resolveTransactionDisplay } = await import(modulePath("transaction-display"));
  
  const transaction = {
    TRANSID: 115,
    TRANSCODE: "Transfer",
    ACCOUNTID: 1,
    TOACCOUNTID: 2, // Different account
    TRANSAMOUNT: 10000
  };
  
  const indexes = {
    linksByTransaction: new Map([["115", [
      { CHECKINGACCOUNTID: 115, LINKTYPE: "Asset", LINKRECORDID: 200 }
    ]]]),
    shareInfoByTransaction: new Map(),
    stocks: new Map(),
    assets: new Map([["200", {
      ASSETID: 200,
      ASSETNAME: "Vehicle"
    }]])
  };
  
  const result = resolveTransactionDisplay(transaction, indexes);
  
  assert.equal(result.displayType, "Transfer");
  assert.equal(result.cssClass, "type-transfer");
  assert.equal(result.context, "Vehicle");
});
