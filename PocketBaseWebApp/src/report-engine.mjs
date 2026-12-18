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
} from "./report-data.mjs?v=20261218-initial-date-v1";
import { formatReportAmount, formatDateRange, formatMonthLabel } from "./report-format.mjs?v=20261218-initial-date-v1";
import { baseCurrencyId } from "./currencies.mjs?v=20261218-initial-date-v1";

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
  description: "Overview of income, expenses and cash flow for the selected period.",
  category: "Summary",
  compute(options, context) {
    const { filtered, accountIndex, currencyIndex, baseCurrency } = context;
    const result = aggregateIncomeExpenses(filtered, accountIndex, currencyIndex);
    const cashFlow = aggregateCashFlow(filtered, accountIndex, currencyIndex);

    const fmt = (v) => formatReportAmount(v, baseCurrency);

    const notes = [];
    if (result.excludedCount > 0) {
      notes.push(`${result.excludedCount} investment-linked transaction(s) excluded from income/expense.`);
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

    return {
      kpis: [
        kpi("Total Income", fmt(result.totalIncome), "in"),
        kpi("Total Expenses", fmt(result.totalExpense), "out"),
        kpi("Net Cash Flow", fmt(result.net), result.net >= 0 ? "in" : "out"),
        kpi("Transactions", String(result.incomeCount + result.exexpenseCount || result.incomeCount + result.expenseCount))
      ],
      sections: [
        {
          title: "Monthly Income vs Expenses",
          type: "bar-chart",
          data: buildMonthlyChartData(result.monthlyData, baseCurrency)
        }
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

    return {
      kpis: [
        kpi("Total Balance (Base)", fmt(result.totalBaseBalance)),
        kpi("Accounts", String(result.accounts.length)),
        kpi("Currencies", String(distinctCurrencies.size))
      ],
      sections: [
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