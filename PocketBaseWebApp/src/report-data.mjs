/**
 * PocketBase data access and aggregation for PocketMMEX Reports.
 *
 * All calculations run locally in the browser using data already loaded
 * into state by workspace.mjs. No additional PocketBase queries are made.
 *
 * Currency conversion uses current BASECONVRATE from CURRENCYFORMATS_V1.
 * This is consistent with MMEX desktop behavior: there are no historical
 * exchange rates applied to report calculations.
 */

import { state } from "./core.mjs";
import { baseCurrencyId, toBase } from "./currencies.mjs?v=20261218-initial-date-v1";
import { localToday, decimal, sumDecimals, formatDecimal, accountBalance, decimalToNumber } from "./balances.mjs?v=20261218-initial-date-v1";
import { categoryPath, categoryIndex } from "./categories.mjs?v=20261218-initial-date-v1";
import { fmtDate } from "./core.mjs";

// ── Index builders ──────────────────────────────────────────────────────────

/** Build account lookup by ACCOUNTID string key. */
function buildAccountIndex(accounts) {
  return new Map(accounts.map(a => [String(a.ACCOUNTID), a]));
}

/** Build currency lookup by CURRENCYID string key. */
function buildCurrencyIndex(currencies) {
  return new Map(currencies.map(c => [String(c.CURRENCYID), c]));
}

/** Build set of TRANSIDs that are linked to assets or stocks. */
function buildInvestmentTransIds(transactionLinks) {
  const ids = new Set();
  for (const link of transactionLinks || []) {
    const type = String(link.LINKTYPE || "").toLowerCase();
    if (type === "asset" || type === "stock") {
      ids.add(String(link.CHECKINGACCOUNTID));
    }
  }
  return ids;
}

// ── Transaction filtering ───────────────────────────────────────────────────

/**
 * Filter and classify transactions for reporting.
 *
 * Exclusion rules (verified against balances.mjs and workspace.mjs):
 *   - DELETEDTIME non-empty → exclude
 *   - STATUS === "V" → exclude (void)
 *   - TRANSDATE > today → exclude (future-dated)
 *   - Date outside [from, through] range → exclude
 *   - Account not in filter → exclude
 *
 * Returns classified groups so callers can apply report-specific rules.
 *
 * @param {object} options
 * @param {string} [options.from] - ISO date inclusive
 * @param {string} [options.through] - ISO date inclusive
 * @param {Set<string>} [options.accountIds] - Empty = all accounts
 * @param {Set<string>} [options.accountTypes] - Empty = all types
 * @returns {{
 *   included: object[],
 *   deposits: object[],
 *   withdrawals: object[],
 *   transfers: object[],
 *   investmentLinked: object[],
 *   excluded: { deleted: number, void: number, future: number, outOfRange: number, accountMismatch: number }
 * }}
 */
function filterTransactionsForReport(options = {}) {
  const { from, through, accountIds, accountTypes } = options;
  const today = localToday();
  const accounts = buildAccountIndex(state.accounts);

  const result = {
    included: [],
    deposits: [],
    withdrawals: [],
    transfers: [],
    investmentLinked: [],
    excluded: { deleted: 0, void: 0, future: 0, outOfRange: 0, accountMismatch: 0 }
  };

  // Pre-build investment set once per call
  const investmentIds = buildInvestmentTransIds(state.transactionLinks);

  for (const t of state.transactions) {
    // Exclusion: deleted
    if (t.DELETEDTIME) {
      result.excluded.deleted++;
      continue;
    }
    // Exclusion: void
    if (t.STATUS === "V") {
      result.excluded.void++;
      continue;
    }
    // Exclusion: future-dated
    const date = fmtDate(t.TRANSDATE);
    if (date > today) {
      result.excluded.future++;
      continue;
    }
    // Exclusion: outside date range
    if (from && date < from) {
      result.excluded.outOfRange++;
      continue;
    }
    if (through && date > through) {
      result.excluded.outOfRange++;
      continue;
    }
    // Exclusion: account filter
    if (accountIds && accountIds.size > 0) {
      const inFilter = accountIds.has(String(t.ACCOUNTID)) || accountIds.has(String(t.TOACCOUNTID));
      if (!inFilter) {
        result.excluded.accountMismatch++;
        continue;
      }
    }
    // Exclusion: account type filter
    if (accountTypes && accountTypes.size > 0) {
      const account = accounts.get(String(t.ACCOUNTID));
      const type = String(account?.ACCOUNTTYPE ?? "").trim().toLowerCase();
      if (!accountTypes.has(type)) {
        result.excluded.accountMismatch++;
        continue;
      }
    }

    // Classification
    result.included.push(t);

    const transcode = t.TRANSCODE;
    if (transcode === "Deposit") {
      result.deposits.push(t);
    } else if (transcode === "Withdrawal") {
      result.withdrawals.push(t);
    } else if (transcode === "Transfer") {
      result.transfers.push(t);
    }

    // Investment detection
    if (investmentIds.has(String(t.TRANSID))) {
      result.investmentLinked.push(t);
    }
  }

  return result;
}

// ── Currency conversion ─────────────────────────────────────────────────────

/**
 * Convert a transaction amount to base currency.
 * Returns { value: number|null, currency: object|null, converted: boolean }.
 *
 * @param {object} transaction
 * @param {Map<string,object>} accountIndex
 * @param {Map<string,object>} currencyIndex
 * @returns {{ value: number|null, baseValue: number|null, currency: object|null, converted: boolean, error: string|null }}
 */
function convertTransactionAmount(transaction, accountIndex, currencyIndex) {
  const account = accountIndex.get(String(transaction.ACCOUNTID));
  const currency = account ? currencyIndex.get(String(account.CURRENCYID)) : null;
  
  // Strict validation: TRANSAMOUNT must be a number
  const raw = transaction.TRANSAMOUNT;
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { value: null, baseValue: null, currency, converted: false, error: "Invalid amount type" };
  }

  const baseId = baseCurrencyId(state.baseCurrencyInfo);
  if (!baseId) {
    return { value: raw, baseValue: null, currency, converted: false, error: "No base currency set" };
  }

  const baseValue = toBase(raw, currency);
  if (!Number.isFinite(baseValue)) {
    return { value: raw, baseValue: null, currency, converted: false, error: "Conversion rate unavailable" };
  }

  return {
    value: raw,
    baseValue,
    currency,
    converted: currency && Number(currency.CURRENCYID) !== baseId,
    error: null
  };
}

// ── Aggregation: Income vs Expenses ─────────────────────────────────────────

/**
 * Aggregate income and expenses with optional account filter.
 * Transfers are always excluded. Investment-linked transactions are
 * separated so callers can decide whether to include them.
 *
 * @param {object} filtered - From filterTransactionsForReport()
 * @param {Map<string,object>} accountIndex
 * @param {Map<string,object>} currencyIndex
 * @param {boolean} includeInvestments - Whether to include investment-linked transactions
 * @returns {{
 *   totalIncome: number,
 *   totalExpense: number,
 *   net: number,
 *   incomeCount: number,
 *   expenseCount: number,
 *   excludedCount: number,
 *   unconvertibleCount: number,
 *   monthlyData: Map<string, { income: number, expense: number }>
 * }}
 */
function aggregateIncomeExpenses(filtered, accountIndex, currencyIndex, includeInvestments = false) {
  let totalIncome = 0, totalExpense = 0;
  let incomeCount = 0, expenseCount = 0, excludedCount = 0, unconvertibleCount = 0;
  const monthlyData = new Map();

  const processTransaction = (t) => {
    const conv = convertTransactionAmount(t, accountIndex, currencyIndex);
    if (conv.baseValue === null) {
      unconvertibleCount++;
      return false;
    }

    const date = fmtDate(t.TRANSDATE);
    const monthKey = date.slice(0, 7); // YYYY-MM
    if (!monthlyData.has(monthKey)) {
      monthlyData.set(monthKey, { income: 0, expense: 0 });
    }
    const month = monthlyData.get(monthKey);

    if (t.TRANSCODE === "Deposit") {
      totalIncome += conv.baseValue;
      month.income += conv.baseValue;
      incomeCount++;
      return true;
    }
    if (t.TRANSCODE === "Withdrawal") {
      totalExpense += conv.baseValue;
      month.expense += conv.baseValue;
      expenseCount++;
      return true;
    }
    return false;
  };

  for (const t of filtered.deposits) {
    const isInvestment = filtered.investmentLinked.includes(t);
    if (isInvestment && !includeInvestments) {
      excludedCount++;
      continue;
    }
    processTransaction(t);
  }
  for (const t of filtered.withdrawals) {
    const isInvestment = filtered.investmentLinked.includes(t);
    if (isInvestment && !includeInvestments) {
      excludedCount++;
      continue;
    }
    processTransaction(t);
  }

  return {
    totalIncome,
    totalExpense,
    net: totalIncome - totalExpense,
    incomeCount,
    expenseCount,
    excludedCount,
    unconvertibleCount,
    monthlyData
  };
}

// ── Aggregation: Category breakdown ─────────────────────────────────────────

/**
 * Aggregate amounts by category, handling split transactions correctly.
 *
 * Split handling (verified against splits.mjs and transactions.mjs):
 *   - If a transaction has splits, use each split's CATEGID and SPLITTRANSAMOUNT
 *   - If no splits, use the transaction's CATEGID and TRANSAMOUNT
 *   - Never aggregate both parent and split amounts (would double-count)
 *   - When a category filter is active, only include matching split amounts
 *
 * @param {object[]} transactions - Filtered transactions (deposits or withdrawals)
 * @param {Map<string,object[]>} splitsByTransaction - From state.splitTransactions
 * @param {Map<string,object>} categoryIndex - From categories.mjs
 * @param {Map<string,object>} accountIndex
 * @param {Map<string,object>} currencyIndex
 * @param {Set<string>} [categoryFilter] - If non-empty, only include these categories
 * @param {Set<string>} investmentIds - Pre-built investment transaction IDs
 * @param {boolean} includeInvestments
 * @returns {{
 *   categories: Map<string, { total: number, count: number, name: string, path: string }>,
 *   total: number,
 *   unconvertibleCount: number,
 *   uncategorized: { total: number, count: number }
 * }}
 */
function aggregateByCategory(transactions, splitsByTransaction, catIndex, accountIndex, currencyIndex, categoryFilter, investmentIds, includeInvestments = false) {
  const catTotals = new Map();
  let total = 0;
  let unconvertibleCount = 0;
  const uncategorized = { total: 0, count: 0 };

  for (const t of transactions) {
    // Skip investment-linked unless included
    if (!includeInvestments && investmentIds.has(String(t.TRANSID))) continue;

    const splits = splitsByTransaction.get(String(t.TRANSID)) || [];
    const hasSplits = splits.length > 0;

    if (hasSplits) {
      // Use split amounts, not parent TRANSAMOUNT
      for (const split of splits) {
        const catId = split.CATEGID != null ? String(split.CATEGID) : null;
        const catKey = catId || "__uncategorized__";

        // Apply category filter at split level
        if (categoryFilter && categoryFilter.size > 0) {
          if (!catId || !categoryFilter.has(catId)) continue;
        }

        const conv = convertTransactionAmount(
          { ...t, TRANSAMOUNT: split.SPLITTRANSAMOUNT },
          accountIndex, currencyIndex
        );
        if (conv.baseValue === null) {
          unconvertibleCount++;
          continue;
        }

        if (!catKey.startsWith("__")) {
          if (!catTotals.has(catKey)) {
            const cat = catIndex.get(catKey);
            const path = cat ? categoryPath(Number(catKey), catIndex) : `Unknown (${catKey})`;
            catTotals.set(catKey, { total: 0, count: 0, name: cat?.CATEGNAME ?? `Unknown (${catKey})`, path });
          }
          const entry = catTotals.get(catKey);
          entry.total += conv.baseValue;
          entry.count++;
          total += conv.baseValue;
        } else {
          uncategorized.total += conv.baseValue;
          uncategorized.count++;
          total += conv.baseValue;
        }
      }
    } else {
      // No splits: use parent transaction
      const catId = t.CATEGID != null && Number(t.CATEGID) > 0 ? String(t.CATEGID) : null;
      const catKey = catId || "__uncategorized__";

      // Apply category filter at transaction level
      if (categoryFilter && categoryFilter.size > 0) {
        if (!catId || !categoryFilter.has(catId)) continue;
      }

      const conv = convertTransactionAmount(t, accountIndex, currencyIndex);
      if (conv.baseValue === null) {
        unconvertibleCount++;
        continue;
      }

      if (!catKey.startsWith("__")) {
        if (!catTotals.has(catKey)) {
          const cat = catIndex.get(catKey);
          const path = cat ? categoryPath(Number(catKey), catIndex) : `Unknown (${catId})`;
          catTotals.set(catKey, { total: 0, count: 0, name: cat?.CATEGNAME ?? `Unknown (${catId})`, path });
        }
        const entry = catTotals.get(catKey);
        entry.total += conv.baseValue;
        entry.count++;
        total += conv.baseValue;
      } else {
        uncategorized.total += conv.baseValue;
        uncategorized.count++;
        total += conv.baseValue;
      }
    }
  }

  return { categories: catTotals, total, unconvertibleCount, uncategorized };
}

// ── Aggregation: Cash flow ──────────────────────────────────────────────────

/**
 * Aggregate cash flow with transfer tracking.
 *
 * Transfer handling (verified against balances.mjs and transactions.mjs):
 *   - Transfers are a single record: source loses TRANSAMOUNT, destination gains TOTRANSAMOUNT
 *   - For "All Accounts" view: internal transfers cancel in net cash flow
 *     (source outflow + destination inflow = 0 when both accounts are in scope)
 *   - For single-account view: show the transfer as incoming or outgoing
 *   - Gross inflow and gross outflow are always preserved
 *   - Transfers are NEVER counted as income or expenses
 *
 * @param {object} filtered - From filterTransactionsForReport()
 * @param {Map<string,object>} accountIndex
 * @param {Map<string,object>} currencyIndex
 * @param {string} [singleAccountId] - If set, show transfers to/from this account
 * @returns {{
 *   totalInflow: number,
 *   totalOutflow: number,
 *   netFlow: number,
 *   transferIn: number,
 *   transferOut: number,
 *   internalTransferNet: number,
 *   monthlyData: Map<string, { inflow: number, outflow: number, transferIn: number, transferOut: number }>,
 *   unconvertibleCount: number
 * }}
 */
function aggregateCashFlow(filtered, accountIndex, currencyIndex, singleAccountId) {
  let totalInflow = 0, totalOutflow = 0;
  let transferIn = 0, transferOut = 0;
  let unconvertibleCount = 0;
  const monthlyData = new Map();

  const getMonth = (date) => {
    const key = date.slice(0, 7);
    if (!monthlyData.has(key)) {
      monthlyData.set(key, { inflow: 0, outflow: 0, transferIn: 0, transferOut: 0 });
    }
    return monthlyData.get(key);
  };

  // Process deposits (inflow)
  for (const t of filtered.deposits) {
    const conv = convertTransactionAmount(t, accountIndex, currencyIndex);
    if (conv.baseValue === null) { unconvertibleCount++; continue; }
    totalInflow += conv.baseValue;
    const month = getMonth(fmtDate(t.TRANSDATE));
    month.inflow += conv.baseValue;
  }

  // Process withdrawals (outflow)
  for (const t of filtered.withdrawals) {
    const conv = convertTransactionAmount(t, accountIndex, currencyIndex);
    if (conv.baseValue === null) { unconvertibleCount++; continue; }
    totalOutflow += conv.baseValue;
    const month = getMonth(fmtDate(t.TRANSDATE));
    month.outflow += conv.baseValue;
  }

  // Process transfers
  const accountIds = new Set(filtered.included.map(t => String(t.ACCOUNTID)));
  for (const t of filtered.transfers) {
    const sourceAccount = accountIndex.get(String(t.ACCOUNTID));
    const destAccount = accountIndex.get(String(t.TOACCOUNTID));
    const sourceCurrency = sourceAccount ? currencyIndex.get(String(sourceAccount.CURRENCYID)) : null;
    const destCurrency = destAccount ? currencyIndex.get(String(destAccount.CURRENCYID)) : null;

    // Source side: money leaving
    const sourceRaw = Number(t.TRANSAMOUNT ?? 0);
    const sourceBase = toBase(sourceRaw, sourceCurrency);
    if (!Number.isFinite(sourceBase)) { unconvertibleCount++; continue; }

    // Destination side: money arriving
    const destRaw = Number(t.TOTRANSAMOUNT ?? t.TRANSAMOUNT ?? 0);
    const destBase = toBase(destRaw, destCurrency);
    if (!Number.isFinite(destBase)) { unconvertibleCount++; continue; }

    const date = fmtDate(t.TRANSDATE);
    const month = getMonth(date);

    if (singleAccountId) {
      // Single account view: show transfer direction relative to that account
      if (String(t.ACCOUNTID) === singleAccountId) {
        transferOut += sourceBase;
        month.transferOut += sourceBase;
      } else if (String(t.TOACCOUNTID) === singleAccountId) {
        transferIn += destBase;
        month.transferIn += destBase;
      }
    } else {
      // All accounts view: track both sides
      // Note: Internal transfers between filtered accounts are shown on both sides
      // but do not affect net flow (which only counts deposits/withdrawals)
      transferOut += sourceBase;
      transferIn += destBase;
      month.transferOut += sourceBase;
      month.transferIn += destBase;
    }
  }

  const netFlow = totalInflow - totalOutflow;

  return {
    totalInflow,
    totalOutflow,
    netFlow,
    transferIn,
    transferOut,
    monthlyData,
    unconvertibleCount
  };
}

// ── Aggregation: Account summary ────────────────────────────────────────────

/**
 * Build account summary with balances and activity.
 *
 * @param {object} filtered - From filterTransactionsForReport()
 * @param {Map<string,object>} accountIndex
 * @param {Map<string,object>} currencyIndex
 * @param {string} [through] - End date for balance calculation (default: today)
 * @param {boolean} includeClosed - Whether to include closed accounts
 * @returns {{
 *   accounts: Array<{
 *     account: object,
 *     currency: object|null,
 *     currentBalance: number,
 *     baseBalance: number|null,
 *     periodIncome: number,
 *     periodExpense: number,
 *     periodTransferIn: number,
 *     periodTransferOut: number,
 *     transactionCount: number
 *   }>,
 *   totalBaseBalance: number,
 *   unconvertibleCount: number
 * }}
 */
function aggregateAccountSummary(filtered, accountIndex, currencyIndex, through, includeClosed = false) {
  const today = through || localToday();
  const results = [];
  let totalBaseBalance = 0;
  let unconvertibleCount = 0;

  // Pre-compute per-account activity from filtered transactions
  const activityByAccount = new Map();
  for (const t of filtered.included) {
    const acctId = String(t.ACCOUNTID);
    if (!activityByAccount.has(acctId)) {
      activityByAccount.set(acctId, { income: 0, expense: 0, transferIn: 0, transferOut: 0, count: 0 });
    }
    const activity = activityByAccount.get(acctId);
    const conv = convertTransactionAmount(t, accountIndex, currencyIndex);
    if (conv.baseValue === null) { unconvertibleCount++; continue; }

    activity.count++;
    if (t.TRANSCODE === "Deposit") activity.income += conv.baseValue;
    else if (t.TRANSCODE === "Withdrawal") activity.expense += conv.baseValue;
    else if (t.TRANSCODE === "Transfer") {
      activity.transferOut += conv.baseValue;
      // Also track destination side
      const destId = String(t.TOACCOUNTID);
      if (!activityByAccount.has(destId)) {
        activityByAccount.set(destId, { income: 0, expense: 0, transferIn: 0, transferOut: 0, count: 0 });
      }
      const destActivity = activityByAccount.get(destId);
      const destRaw = Number(t.TOTRANSAMOUNT ?? t.TRANSAMOUNT ?? 0);
      const destAccount = accountIndex.get(destId);
      const destCurrency = destAccount ? currencyIndex.get(String(destAccount.CURRENCYID)) : null;
      const destBase = toBase(destRaw, destCurrency);
      if (Number.isFinite(destBase)) {
        destActivity.transferIn += destBase;
      }
    }
  }

  for (const account of state.accounts) {
    // Skip closed accounts unless explicitly included
    if (!includeClosed && account.STATUS === "Closed") {
      continue;
    }
    
    const currency = currencyIndex.get(String(account.CURRENCYID));
    let currentBalance;
    try {
      currentBalance = decimalToNumber(accountBalance(account, state.transactions, today));
    } catch {
      currentBalance = null;
    }

    const baseBalance = currentBalance !== null ? toBase(currentBalance, currency) : null;
    if (baseBalance !== null && Number.isFinite(baseBalance)) {
      totalBaseBalance += baseBalance;
    } else if (currentBalance !== null) {
      unconvertibleCount++;
    }

    const activity = activityByAccount.get(String(account.ACCOUNTID)) || { income: 0, expense: 0, transferIn: 0, transferOut: 0, count: 0 };

    results.push({
      account,
      currency,
      currentBalance,
      baseBalance: Number.isFinite(baseBalance) ? baseBalance : null,
      periodIncome: activity.income,
      periodExpense: activity.expense,
      periodTransferIn: activity.transferIn,
      periodTransferOut: activity.transferOut,
      transactionCount: activity.count
    });
  }

  return { accounts: results, totalBaseBalance, unconvertibleCount };
}

// ── Period grouping ─────────────────────────────────────────────────────────

/**
 * Get sorted list of month keys (YYYY-MM) between two dates.
 */
function monthRange(from, through) {
  const months = [];
  const start = from ? new Date(from + "T00:00:00Z") : new Date();
  const end = through ? new Date(through + "T00:00:00Z") : new Date();
  start.setUTCDate(1);
  const current = new Date(start);
  while (current <= end) {
    const y = current.getUTCFullYear();
    const m = String(current.getUTCMonth() + 1).padStart(2, "0");
    months.push(`${y}-${m}`);
    current.setUTCMonth(current.getUTCMonth() + 1);
  }
  return months;
}

// ── Exports ─────────────────────────────────────────────────────────────────

export {
  buildAccountIndex,
  buildCurrencyIndex,
  buildInvestmentTransIds,
  filterTransactionsForReport,
  convertTransactionAmount,
  aggregateIncomeExpenses,
  aggregateByCategory,
  aggregateCashFlow,
  aggregateAccountSummary,
  monthRange
};