/**
 * Report registry and execution engine for PocketMMEX Reports.
 *
 * Reports are registered as objects with a compute() function.
 * The engine handles execution, result formatting and error handling.
 */

import { state } from "./core.mjs";
import {
  buildAccountIndex,
  buildCurrencyIndex,
  buildInvestmentTransIds,
  filterTransactionsForReport,
  aggregateIncomeExpenses,
  aggregateByCategory,
  aggregateCashFlow,
  aggregateAccountSummary,
  monthRange
} from "./report-data.mjs?v=20261230-reports-v1";
import { formatReportAmount, formatDateRange, formatMonthLabel } from "./report-format.mjs?v=20261230-reports-v1";
import { baseCurrencyId } from "./currencies.mjs?v=20261230-reports-v1";
import { accountBalance, decimalToNumber } from "./balances.mjs?v=20261230-reports-v1";
import { toBase as toBaseReport } from "./currencies.mjs?v=20261230-reports-v1";
import { assetAccount, buildAssetLinkIndex, computeCurrentValue } from "./assets.mjs?v=20261230-reports-v1";
import { stockPositions } from "./investments.mjs?v=20261230-reports-v1";

// ── Report registry ─────────────────────────────────────────────────────────

const registry = new Map();

/**
 * Register a report definition.
 *
 * @param {object} definition
 * @param {string} definition.id - Unique identifier
 * @param {string} definition.label - Display name
 * @param {string} definition.description - Short description
 * @param {string} definition.category - Group label (e.g. "Summary", "Categories")
 * @param {boolean} [definition.supportsDateRange=true]
 * @param {boolean} [definition.supportsAccountFilter=true]
 * @param {boolean} [definition.supportsCategoryFilter=false]
 * @param {function} definition.compute - (options, context) => ReportResult
 */
function registerReport(definition) {
  if (!definition.id || !definition.label || !definition.compute) {
    throw new Error("Report definition requires id, label and compute()");
  }
  registry.set(definition.id, {
    id: definition.id,
    label: definition.label,
    description: definition.description || "",
    category: definition.category || "Reports",
    supportsDateRange: definition.supportsDateRange !== false,
    supportsAccountFilter: definition.supportsAccountFilter !== false,
    supportsCategoryFilter: definition.supportsCategoryFilter === true,
    accountTypes: definition.accountTypes || null,
    compute: definition.compute
  });
}

/** Get a registered report by ID. */
function getReport(id) {
  return registry.get(id) || null;
}

/** List all registered reports, grouped by category. */
function listReports() {
  const groups = new Map();
  for (const report of registry.values()) {
    if (!groups.has(report.category)) {
      groups.set(report.category, []);
    }
    groups.get(report.category).push(report);
  }
  return groups;
}

// ── Execution context ───────────────────────────────────────────────────────

/**
 * Build the execution context from current state and filter options.
 *
 * @param {object} options - Filter options from the UI
 * @param {string} [options.from] - ISO date inclusive
 * @param {string} [options.through] - ISO date inclusive
 * @param {string} [options.accountId] - Single account filter (empty = all)
 * @param {string} [options.categoryId] - Single category filter (empty = all)
 * @returns {object} context with pre-built indexes and filtered data
 */
function buildContext(options = {}) {
  const accountIndex = buildAccountIndex(state.accounts);
  const currencyIndex = buildCurrencyIndex(state.currencies);
  const categoryIndex = new Map(state.categories.map(c => [String(c.CATEGID), c]));
  
  // Build investment transaction IDs once per context
  const investmentIds = buildInvestmentTransIds(state.transactionLinks);

  // Build account ID set for filtering
  const accountIds = options.accountId ? new Set([options.accountId]) : new Set();
  const categoryIds = options.categoryId ? new Set([options.categoryId]) : new Set();

  // Filter transactions
  const filtered = filterTransactionsForReport({
    from: options.from,
    through: options.through,
    accountIds: accountIds.size > 0 ? accountIds : undefined
  });

  // Determine base currency
  const baseId = baseCurrencyId(state.baseCurrencyInfo);
  const baseCurrency = baseId ? currencyIndex.get(String(baseId)) : null;

  return {
    options,
    accountIndex,
    currencyIndex,
    categoryIndex,
    investmentIds,
    filtered,
    baseCurrency,
    baseCurrencyId: baseId,
    dateRange: formatDateRange(options.from, options.through)
  };
}

/**
 * Execute a registered report.
 *
 * @param {string} reportId
 * @param {object} options - Filter options
 * @returns {object} ReportResult or error
 */
function executeReport(reportId, options = {}) {
  const report = getReport(reportId);
  if (!report) {
    return { error: `Unknown report: ${reportId}` };
  }

  try {
    const context = buildContext(options);
    return report.compute(options, context);
  } catch (error) {
    return { error: `Report computation failed: ${error.message}` };
  }
}

// ── Helper: build KPI array ─────────────────────────────────────────────────

function kpi(label, value, tone) {
  return { label, value, tone: tone || undefined };
}

// ── Report: Summary / Overview (default landing page) ───────────────────────

registerReport({
  id: "summary",
  label: "Summary",
  description: "Period income and expenses plus a separate current financial position snapshot.",
  category: "Summary",
  compute(options, context) {
    const { filtered, accountIndex, currencyIndex, baseCurrency } = context;
    const result = aggregateIncomeExpenses(filtered, accountIndex, currencyIndex);
    const fmt = (v) => formatReportAmount(v, baseCurrency);
    const currentBalance = account => {
      try { return toBaseReport(decimalToNumber(accountBalance(account, state.transactions)), currencyIndex.get(String(account.CURRENCYID))); }
      catch { return null; }
    };
    const cashTypes = new Set(["checking", "savings", "cash", "term"]);
    const cashTotal = state.accounts.filter(a => cashTypes.has(String(a.ACCOUNTTYPE).toLowerCase()) && a.STATUS !== "Closed").reduce((sum, a) => sum + (currentBalance(a) ?? 0), 0);
    const liabilityAccounts = state.accounts.filter(a => ["credit card", "loan"].includes(String(a.ACCOUNTTYPE).toLowerCase()) && a.STATUS !== "Closed");
    const liabilities = liabilityAccounts.reduce((sum, a) => sum + (currentBalance(a) ?? 0), 0);
    let investmentValue = 0, missingInvestmentPrices = 0;
    for (const position of stockPositions()) {
      if (!position.account || !position.priceAvailable) { missingInvestmentPrices++; continue; }
      const converted = toBaseReport(position.marketValue, position.currency);
      if (Number.isFinite(converted)) investmentValue += converted; else missingInvestmentPrices++;
    }
    const assetLinkIndex = buildAssetLinkIndex(new Map(state.transactions.map(t => [String(t.TRANSID), t])), new Date().toISOString().slice(0, 10));
    let assetValue = 0, orphanAssets = 0;
    for (const asset of state.assets) {
      const account = assetAccount(asset, state.accounts);
      if (!account) { orphanAssets++; continue; }
      const value = computeCurrentValue(asset, assetLinkIndex);
      const converted = value === null ? NaN : toBaseReport(value, currencyIndex.get(String(account.CURRENCYID)));
      if (Number.isFinite(converted)) assetValue += converted;
    }
    const netWorthEstimate = cashTotal + investmentValue + assetValue + liabilities;

    const notes = [];
    if (result.excludedCount > 0) {
      notes.push(`${result.excludedCount} asset- or investment-linked transaction(s) excluded from ordinary income/expense.`);
    }
    if (result.unconvertibleCount > 0) {
      notes.push(`${result.unconvertibleCount} transaction(s) excluded due to missing conversion rate.`);
    }
    if (!baseCurrency) {
      notes.push("No base currency set — amounts shown in account currencies without conversion.");
    }
    if (options.from || options.through) {
      notes.push(`Period: ${context.dateRange}`);
    }
    notes.push("This is an income/expense view of ledger deposits and withdrawals, not a complete cash-flow statement. Transfers (including credit-card and loan payments) are excluded; withdrawals recorded on Credit Card or Loan accounts remain expenses. Use Credit Cards & Loans for current liability balances.");
    notes.push("Current Financial Position is a current snapshot, independent of the selected period. Liability balances follow MMEX signs (negative amounts owed). Investment value uses saved current prices; missing prices are excluded.");
    if (missingInvestmentPrices) notes.push(`${missingInvestmentPrices} investment position(s) have no usable current price and are excluded from investment value.`);
    if (orphanAssets) notes.push(`${orphanAssets} asset(s) without a same-name Asset account are excluded from asset value.`);

    return {
      kpis: [
        kpi("Total Income", fmt(result.totalIncome), "in"),
        kpi("Total Expenses", fmt(result.totalExpense), "out"),
        kpi("Net Cash Flow", fmt(result.net), result.net >= 0 ? "in" : "out"),
        kpi("Transactions", String(result.incomeCount + result.expenseCount)),
        kpi("Current Cash", fmt(cashTotal)),
        kpi("Investments", fmt(investmentValue)),
        kpi("Assets", fmt(assetValue)),
        kpi("Liabilities", fmt(liabilities)),
        kpi("Estimated Net Worth", fmt(netWorthEstimate))
      ],
      sections: [
        {
          title: "Monthly Income vs Expenses",
          type: "bar-chart",
          data: buildMonthlyChartData(result.monthlyData, baseCurrency)
        },
        { title: "Current Financial Position", type: "table", columns: [{ key: "component", label: "Component" }, { key: "value", label: "Value (Base)", align: "num" }], rows: [
          { component: "Cash and bank accounts", value: fmt(cashTotal) },
          { component: "Investment securities", value: fmt(investmentValue) },
          { component: "Assets", value: fmt(assetValue) },
          { component: "Credit cards and loans", value: fmt(liabilities) },
          { component: "Estimated net worth", value: fmt(netWorthEstimate) }
        ] }
      ],
      notes,
      excludedCount: result.excludedCount + result.unconvertibleCount
    };
  }
});

// ── Report: Income vs Expenses ──────────────────────────────────────────────

registerReport({
  id: "income-expenses",
  label: "Income vs Expenses",
  description: "Compare income and expenses over time.",
  category: "Summary",
  compute(options, context) {
    const { filtered, accountIndex, currencyIndex, baseCurrency } = context;
    const result = aggregateIncomeExpenses(filtered, accountIndex, currencyIndex);

    const fmt = (v) => formatReportAmount(v, baseCurrency);

    const notes = [];
    notes.push("Transfers are excluded from income and expense calculations.");
    if (result.excludedCount > 0) {
      notes.push(`${result.excludedCount} investment-linked transaction(s) excluded.`);
    }
    if (result.unconvertibleCount > 0) {
      notes.push(`${result.unconvertibleCount} transaction(s) excluded due to missing conversion rate.`);
    }

    return {
      kpis: [
        kpi("Total Income", fmt(result.totalIncome), "in"),
        kpi("Total Expenses", fmt(result.totalExpense), "out"),
        kpi("Net", fmt(result.net), result.net >= 0 ? "in" : "out"),
        kpi("Income Transactions", String(result.incomeCount)),
        kpi("Expense Transactions", String(result.expenseCount))
      ],
      sections: [
        {
          title: "Monthly Breakdown",
          type: "bar-chart",
          data: buildMonthlyChartData(result.monthlyData, baseCurrency)
        },
        {
          title: "Monthly Details",
          type: "table",
          columns: [
            { key: "month", label: "Month" },
            { key: "income", label: "Income", align: "num" },
            { key: "expense", label: "Expenses", align: "num" },
            { key: "net", label: "Net", align: "num" }
          ],
          rows: buildMonthlyTableRows(result.monthlyData, baseCurrency)
        }
      ],
      notes,
      excludedCount: result.excludedCount + result.unconvertibleCount
    };
  }
});

// ── Report: Cash Flow ───────────────────────────────────────────────────────

registerReport({
  id: "cash-flow",
  label: "Cash Flow",
  description: "Track cash movements including transfers.",
  category: "Summary",
  compute(options, context) {
    const { filtered, accountIndex, currencyIndex, baseCurrency, options: opts } = context;
    const singleAccountId = opts.accountId || null;
    const result = aggregateCashFlow(filtered, accountIndex, currencyIndex, singleAccountId);

    const fmt = (v) => formatReportAmount(v, baseCurrency);

    const notes = [];
    notes.push("Transfers are shown separately and are not counted as income or expenses.");
    if (singleAccountId) {
      notes.push(`Single account view: transfers show as incoming or outgoing relative to the selected account.`);
    } else {
      notes.push(`All accounts view: internal transfers between filtered accounts cancel in net cash flow.`);
    }
    if (result.unconvertibleCount > 0) {
      notes.push(`${result.unconvertibleCount} transaction(s) excluded due to missing conversion rate.`);
    }

    return {
      kpis: [
        kpi("Gross Inflow", fmt(result.totalInflow), "in"),
        kpi("Gross Outflow", fmt(result.totalOutflow), "out"),
        kpi("Net Flow", fmt(result.netFlow), result.netFlow >= 0 ? "in" : "out"),
        kpi("Transfer In", fmt(result.transferIn)),
        kpi("Transfer Out", fmt(result.transferOut))
      ],
      sections: [
        {
          title: "Monthly Cash Flow",
          type: "table",
          columns: [
            { key: "month", label: "Month" },
            { key: "inflow", label: "Inflow", align: "num" },
            { key: "outflow", label: "Outflow", align: "num" },
            { key: "transferIn", label: "Transfer In", align: "num" },
            { key: "transferOut", label: "Transfer Out", align: "num" },
            { key: "net", label: "Net", align: "num" }
          ],
          rows: buildCashFlowTableRows(result.monthlyData, baseCurrency)
        }
      ],
      notes,
      excludedCount: result.unconvertibleCount
    };
  }
});

// ── Report: Expenses by Category ────────────────────────────────────────────

registerReport({
  id: "expenses-by-category",
  label: "Expenses by Category",
  description: "Breakdown of expenses by category.",
  category: "Categories",
  supportsCategoryFilter: true,
  compute(options, context) {
    const { filtered, accountIndex, currencyIndex, categoryIndex, investmentIds, baseCurrency, options: opts } = context;
    const categoryFilter = opts.categoryId ? new Set([opts.categoryId]) : undefined;

    const result = aggregateByCategory(
      filtered.withdrawals,
      state.splitTransactions,
      categoryIndex,
      accountIndex,
      currencyIndex,
      categoryFilter,
      investmentIds
    );

    const fmt = (v) => formatReportAmount(v, baseCurrency);

    const notes = [];
    notes.push("Transfers are excluded. Split transactions use split-level categories.");
    if (categoryFilter) {
      notes.push("Category filter applied: only matching split amounts are included.");
    }
    if (result.unconvertibleCount > 0) {
      notes.push(`${result.unconvertibleCount} split/transaction(s) excluded due to missing conversion rate.`);
    }

    const sortedCategories = [...result.categories.entries()]
      .sort((a, b) => b[1].total - a[1].total);

    return {
      kpis: [
        kpi("Total Expenses", fmt(result.total), "out"),
        kpi("Categories", String(result.categories.size)),
        kpi("Uncategorized", fmt(result.uncategorized.total), result.uncategorized.total > 0 ? "out" : undefined)
      ],
      sections: [
        {
          title: "Category Breakdown",
          type: "donut-chart",
          data: buildDonutChartData(sortedCategories, result.total, baseCurrency)
        },
        {
          title: "Category Details",
          type: "table",
          columns: [
            { key: "category", label: "Category" },
            { key: "total", label: "Total", align: "num" },
            { key: "count", label: "Transactions", align: "num" },
            { key: "percent", label: "Share", align: "num" }
          ],
          rows: sortedCategories.map(([id, entry]) => ({
            category: entry.path || entry.name,
            total: fmt(entry.total),
            count: entry.count,
            percent: result.total > 0 ? `${((entry.total / result.total) * 100).toFixed(1)}%` : "—"
          }))
        }
      ],
      notes,
      excludedCount: result.unconvertibleCount
    };
  }
});

// ── Report: Income by Category ──────────────────────────────────────────────

registerReport({
  id: "income-by-category",
  label: "Income by Category",
  description: "Breakdown of income by category.",
  category: "Categories",
  supportsCategoryFilter: true,
  compute(options, context) {
    const { filtered, accountIndex, currencyIndex, categoryIndex, investmentIds, baseCurrency, options: opts } = context;
    const categoryFilter = opts.categoryId ? new Set([opts.categoryId]) : undefined;

    const result = aggregateByCategory(
      filtered.deposits,
      state.splitTransactions,
      categoryIndex,
      accountIndex,
      currencyIndex,
      categoryFilter,
      investmentIds
    );

    const fmt = (v) => formatReportAmount(v, baseCurrency);

    const notes = [];
    notes.push("Transfers are excluded. Split transactions use split-level categories.");
    if (categoryFilter) {
      notes.push("Category filter applied: only matching split amounts are included.");
    }
    if (result.unconvertibleCount > 0) {
      notes.push(`${result.unconvertibleCount} split/transaction(s) excluded due to missing conversion rate.`);
    }

    const sortedCategories = [...result.categories.entries()]
      .sort((a, b) => b[1].total - a[1].total);

    return {
      kpis: [
        kpi("Total Income", fmt(result.total), "in"),
        kpi("Categories", String(result.categories.size)),
        kpi("Uncategorized", fmt(result.uncategorized.total), result.uncategorized.total > 0 ? "in" : undefined)
      ],
      sections: [
        {
          title: "Category Breakdown",
          type: "donut-chart",
          data: buildDonutChartData(sortedCategories, result.total, baseCurrency)
        },
        {
          title: "Category Details",
          type: "table",
          columns: [
            { key: "category", label: "Category" },
            { key: "total", label: "Total", align: "num" },
            { key: "count", label: "Transactions", align: "num" },
            { key: "percent", label: "Share", align: "num" }
          ],
          rows: sortedCategories.map(([id, entry]) => ({
            category: entry.path || entry.name,
            total: fmt(entry.total),
            count: entry.count,
            percent: result.total > 0 ? `${((entry.total / result.total) * 100).toFixed(1)}%` : "—"
          }))
        }
      ],
      notes,
      excludedCount: result.unconvertibleCount
    };
  }
});

// ── Report: Account Summary ─────────────────────────────────────────────────

registerReport({
  id: "account-summary",
  label: "Account Summary",
  description: "Current balances and period activity for accounts.",
  category: "Summary",
  compute(options, context) {
    const { filtered, accountIndex, currencyIndex, baseCurrency, options: opts } = context;
    const includeClosed = opts.includeClosed === true;
    const result = aggregateAccountSummary(filtered, accountIndex, currencyIndex, opts.through, includeClosed);

    const fmt = (v, currency) => formatReportAmount(v, currency || baseCurrency);

    const notes = [];
    notes.push("Balances are current (as of today), not as of the selected Through date.");
    notes.push("Balances are calculated by replaying all transactions from initial balance.");
    notes.push("Multi-currency: original currency balances shown per account; aggregate totals use base currency conversion.");
    if (!includeClosed) {
      notes.push("Closed accounts are excluded from this view. Use the Include Closed Accounts filter to show them.");
    }
    if (result.unconvertibleCount > 0) {
      notes.push(`${result.unconvertibleCount} account(s) excluded from totals due to missing conversion rate.`);
    }

    // Count distinct currencies among included accounts
    const distinctCurrencies = new Set(result.accounts.map(a => String(a.account.CURRENCYID)));
    const byType = new Map();
    for (const entry of result.accounts) {
      const type = String(entry.account.ACCOUNTTYPE || "Other");
      if (!byType.has(type)) byType.set(type, { count: 0, baseBalance: 0, hasBalance: false, income: 0, expense: 0 });
      const group = byType.get(type);
      group.count++;
      if (entry.baseBalance !== null) { group.baseBalance += entry.baseBalance; group.hasBalance = true; }
      group.income += entry.periodIncome;
      group.expense += entry.periodExpense;
    }

    return {
      kpis: [
        kpi("Total Balance (Base)", fmt(result.totalBaseBalance)),
        kpi("Accounts", String(result.accounts.length)),
        kpi("Currencies", String(distinctCurrencies.size))
      ],
      sections: [
        {
          title: "By Account Type",
          type: "table",
          columns: [
            { key: "type", label: "Account Type" },
            { key: "count", label: "Accounts", align: "num" },
            { key: "balance", label: "Balance (Base)", align: "num" },
            { key: "income", label: "Period Income", align: "num" },
            { key: "expense", label: "Period Expense", align: "num" }
          ],
          rows: [...byType.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([type, group]) => ({
            type,
            count: group.count,
            balance: group.hasBalance ? fmt(group.baseBalance) : "—",
            income: group.income > 0 ? fmt(group.income) : "—",
            expense: group.expense > 0 ? fmt(group.expense) : "—"
          }))
        },
        {
          title: "Account Details",
          type: "table",
          columns: [
            { key: "account", label: "Account" },
            { key: "type", label: "Type" },
            { key: "currency", label: "Currency" },
            { key: "balance", label: "Balance", align: "num" },
            { key: "baseBalance", label: "Balance (Base)", align: "num" },
            { key: "income", label: "Period Income", align: "num" },
            { key: "expense", label: "Period Expense", align: "num" }
          ],
          rows: result.accounts.map(entry => ({
            account: entry.account.ACCOUNTNAME,
            type: entry.account.ACCOUNTTYPE,
            currency: entry.currency?.CURRENCY_SYMBOL || entry.currency?.CURRENCYNAME || "—",
            balance: fmt(entry.currentBalance, entry.currency),
            baseBalance: entry.baseBalance !== null ? fmt(entry.baseBalance) : "—",
            income: entry.periodIncome > 0 ? fmt(entry.periodIncome) : "—",
            expense: entry.periodExpense > 0 ? fmt(entry.periodExpense) : "—"
          }))
        }
      ],
      notes,
      excludedCount: result.unconvertibleCount
    };
  }
});

// Account-type reports use the account's own balance semantics and avoid
// folding investment holdings or asset values into ordinary cash totals.
registerReport({
  id: "investment-summary",
  label: "Investment Portfolio",
  description: "Investment account cash and security holdings at current saved prices.",
  category: "Accounts",
  accountTypes: ["Investment"],
  compute(options, context) {
    const investmentAccounts = state.accounts.filter(a => String(a.ACCOUNTTYPE).toLowerCase() === "investment");
    const selected = options.accountId ? investmentAccounts.filter(a => String(a.ACCOUNTID) === String(options.accountId)) : investmentAccounts;
    const accountIds = new Set(selected.map(a => String(a.ACCOUNTID)));
    const rows = [];
    for (const stock of state.stocks) {
      const account = context.accountIndex.get(String(stock.HELDAT));
      if (!account || !accountIds.has(String(account.ACCOUNTID))) continue;
      const linked = state.transactionLinks.filter(l => String(l.LINKTYPE).toLowerCase() === "stock" && String(l.LINKRECORDID) === String(stock.STOCKID));
      let shares = linked.length ? 0 : Number(stock.NUMSHARES || 0), basis = linked.length ? 0 : Number(stock.VALUE || 0);
      for (const link of linked) {
        const tx = state.transactions.find(t => String(t.TRANSID) === String(link.CHECKINGACCOUNTID));
        const info = state.shareInfo.find(s => String(s.CHECKINGACCOUNTID) === String(link.CHECKINGACCOUNTID));
        if (!tx || !info || tx.DELETEDTIME || tx.STATUS === "V") continue;
        const qty = Number(info.SHARENUMBER), price = Number(info.SHAREPRICE), fee = Number(info.SHARECOMMISSION || 0);
        if (!Number.isFinite(qty) || !Number.isFinite(price)) continue;
        const avg = shares > 0 ? basis / shares : 0;
        basis = qty > 0 ? basis + qty * price + fee : Math.max(0, basis + qty * avg);
        shares = Math.max(0, shares + qty);
      }
      const currency = context.currencyIndex.get(String(account.CURRENCYID));
      const price = Number(stock.CURRENTPRICE);
      const market = Number.isFinite(price) && price >= 0 ? shares * price : null;
      const convertedMarket = market === null ? null : toBaseReport(market, currency);
      const convertedBasis = toBaseReport(basis, currency);
      rows.push({ security: stock.SYMBOL || stock.STOCKNAME || `Stock ${stock.STOCKID}`, account: account.ACCOUNTNAME, shares: shares.toLocaleString(), value: convertedMarket === null ? "No saved price" : formatReportAmount(convertedMarket, context.baseCurrency), gain: convertedMarket === null || convertedBasis === null ? "—" : formatReportAmount(convertedMarket - convertedBasis, context.baseCurrency) });
    }
    const cash = selected.reduce((sum, a) => {
      try { const raw = decimalToNumber(accountBalance(a, state.transactions)); const converted = toBaseReport(raw, context.currencyIndex.get(String(a.CURRENCYID))); return sum + (converted ?? 0); } catch { return sum; }
    }, 0);
    return { kpis: [kpi("Investment Accounts", String(selected.length)), kpi("Portfolio Cash", formatReportAmount(cash, context.baseCurrency)), kpi("Holdings", String(rows.length))], sections: [{ title: "Security Holdings", type: "table", columns: [{key:"security",label:"Security"},{key:"account",label:"Account"},{key:"shares",label:"Shares",align:"num"},{key:"value",label:"Market Value (Base)",align:"num"},{key:"gain",label:"Unrealized Gain (Base)",align:"num"}], rows }], notes: ["Uses current saved MMEX prices and current holdings; it is not a historical valuation for the selected date range.", "Portfolio cash and security market value are shown separately. Missing saved prices are not estimated."] };
  }
});

registerReport({
  id: "liability-summary",
  label: "Credit Cards & Loans",
  description: "Current liability balances and period activity for credit card and loan accounts.",
  category: "Accounts",
  accountTypes: ["Credit Card", "Loan"],
  compute(options, context) {
    const kinds = new Set(["credit card", "loan"]);
    const rows = state.accounts.filter(a => kinds.has(String(a.ACCOUNTTYPE).toLowerCase()) && (!options.accountId || String(a.ACCOUNTID) === String(options.accountId))).map(a => {
      const currency = context.currencyIndex.get(String(a.CURRENCYID));
      let balance = null;
      try { balance = toBaseReport(decimalToNumber(accountBalance(a, state.transactions)), currency); } catch {}
      const activity = context.filtered.included.filter(t => String(t.ACCOUNTID) === String(a.ACCOUNTID));
      const charges = activity.filter(t => t.TRANSCODE === "Withdrawal").reduce((n,t) => n + (toBaseReport(Number(t.TRANSAMOUNT), currency) || 0), 0);
      const credits = activity.filter(t => t.TRANSCODE === "Deposit").reduce((n,t) => n + (toBaseReport(Number(t.TRANSAMOUNT), currency) || 0), 0);
      return { account: a.ACCOUNTNAME, type: a.ACCOUNTTYPE, balance: balance === null ? "—" : formatReportAmount(balance, context.baseCurrency), charges: formatReportAmount(charges, context.baseCurrency), payments: formatReportAmount(credits, context.baseCurrency) };
    });
    return { kpis: [kpi("Liability Accounts", String(rows.length))], sections: [{ title: "Current Balances and Period Activity", type: "table", columns: [{key:"account",label:"Account"},{key:"type",label:"Type"},{key:"balance",label:"Current Balance (Base)",align:"num"},{key:"charges",label:"Withdrawals",align:"num"},{key:"payments",label:"Deposits / Payments",align:"num"}], rows }], notes: ["Balances retain MMEX account sign conventions; negative balances represent amounts owed.", "Transfers are excluded from charges and payments. Current balances are as of today, independent of the selected date range."] };
  }
});

registerReport({
  id: "assets-net-worth",
  label: "Assets & Net Worth",
  description: "Current MMEX asset values, matching asset accounts, and estimated net worth.",
  category: "Accounts",
  accountTypes: ["Asset"],
  supportsDateRange: false,
  compute(options, context) {
    const selectedAccount = options.accountId ? context.accountIndex.get(String(options.accountId)) : null;
    const accounts = state.accounts.filter(a => String(a.ACCOUNTTYPE).toLowerCase() === "asset" && (!selectedAccount || String(a.ACCOUNTID) === String(selectedAccount.ACCOUNTID)));
    const linkIndex = buildAssetLinkIndex(new Map(state.transactions.map(t => [String(t.TRANSID), t])), new Date().toISOString().slice(0, 10));
    const rows = state.assets.filter(asset => !selectedAccount || String(assetAccount(asset, state.accounts)?.ACCOUNTID) === String(selectedAccount.ACCOUNTID)).map(asset => {
      const account = assetAccount(asset, state.accounts);
      const currency = account ? context.currencyIndex.get(String(account.CURRENCYID)) : null;
      const current = computeCurrentValue(asset, linkIndex);
      const baseValue = account && current !== null ? toBaseReport(current, currency) : null;
      return { asset: asset.ASSETNAME, type: asset.ASSETTYPE || "—", status: asset.ASSETSTATUS || "—", account: account?.ACCOUNTNAME || "Orphan (excluded)", value: baseValue === null || !Number.isFinite(baseValue) ? "—" : formatReportAmount(baseValue, context.baseCurrency), baseValue, orphan: !account };
    });
    const assetTotal = rows.reduce((sum, row) => sum + (row.baseValue ?? 0), 0);
    const cash = accounts.reduce((sum, account) => {
      try { const value = toBaseReport(decimalToNumber(accountBalance(account, state.transactions)), context.currencyIndex.get(String(account.CURRENCYID))); return sum + (Number.isFinite(value) ? value : 0); } catch { return sum; }
    }, 0);
    const liabilities = state.accounts.filter(a => ["credit card", "loan"].includes(String(a.ACCOUNTTYPE).toLowerCase())).reduce((sum, account) => {
      try { const value = toBaseReport(decimalToNumber(accountBalance(account, state.transactions)), context.currencyIndex.get(String(account.CURRENCYID))); return sum + (Number.isFinite(value) ? value : 0); } catch { return sum; }
    }, 0);
    return { kpis: [kpi("Asset Account Cash", formatReportAmount(cash, context.baseCurrency)), kpi("Matched Asset Values", formatReportAmount(assetTotal, context.baseCurrency)), kpi("Estimated Net Worth", formatReportAmount(cash + assetTotal + liabilities, context.baseCurrency))], sections: [{ title: "Assets", type: "table", columns: [{key:"asset",label:"Asset"},{key:"type",label:"Type"},{key:"status",label:"Status"},{key:"account",label:"Matched Account"},{key:"value",label:"Current Value (Base)",align:"num"}], rows }], notes: ["Asset values follow MMEX linked transaction and automatic revaluation rules. Assets without a same-name Asset account are listed as orphans and excluded from totals.", "Estimated net worth adds Asset account cash, matched asset values, and Credit Card/Loan balances using MMEX balance signs. Investment holdings are excluded; this is not a complete household net worth when investments exist."] };
  }
});

// ── Chart data builders ─────────────────────────────────────────────────────

function buildMonthlyChartData(monthlyData, baseCurrency) {
  const months = [...monthlyData.keys()].sort();
  return {
    type: "grouped-bar",
    series: [
      {
        name: "Income",
        color: "#16834a",
        data: months.map(m => monthlyData.get(m)?.income || 0)
      },
      {
        name: "Expenses",
        color: "#b42318",
        data: months.map(m => monthlyData.get(m)?.expense || 0)
      }
    ],
    labels: months.map(formatMonthLabel),
    currency: baseCurrency
  };
}

function buildMonthlyTableRows(monthlyData, baseCurrency) {
  const months = [...monthlyData.keys()].sort();
  const fmt = (v) => formatReportAmount(v, baseCurrency);
  return months.map(m => {
    const data = monthlyData.get(m);
    const net = (data?.income || 0) - (data?.expense || 0);
    return {
      month: formatMonthLabel(m),
      income: fmt(data?.income || 0),
      expense: fmt(data?.expense || 0),
      net: fmt(net)
    };
  });
}

function buildCashFlowTableRows(monthlyData, baseCurrency) {
  const months = [...monthlyData.keys()].sort();
  const fmt = (v) => formatReportAmount(v, baseCurrency);
  return months.map(m => {
    const data = monthlyData.get(m);
    const net = (data?.inflow || 0) - (data?.outflow || 0);
    return {
      month: formatMonthLabel(m),
      inflow: fmt(data?.inflow || 0),
      outflow: fmt(data?.outflow || 0),
      transferIn: fmt(data?.transferIn || 0),
      transferOut: fmt(data?.transferOut || 0),
      net: fmt(net)
    };
  });
}

const DONUT_COLORS = ["#315fce", "#16834a", "#b42318", "#d99a20", "#8b5cf6", "#059669", "#dc2626", "#7c3aed", "#0891b2", "#ca8a04"];

function buildDonutChartData(sortedCategories, total, baseCurrency) {
  const top = sortedCategories.slice(0, 10);
  const otherTotal = sortedCategories.slice(10).reduce((sum, [, e]) => sum + e.total, 0);

  const segments = top.map(([id, entry], i) => ({
    label: entry.path || entry.name,
    value: entry.total,
    color: DONUT_COLORS[i % DONUT_COLORS.length]
  }));

  if (otherTotal > 0) {
    segments.push({
      label: `Other (${sortedCategories.length - 10})`,
      value: otherTotal,
      color: "#94a3b8"
    });
  }

  return {
    type: "donut",
    segments,
    total,
    currency: baseCurrency
  };
}

export { registerReport, getReport, listReports, executeReport, buildContext };
