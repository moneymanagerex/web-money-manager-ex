/**
 * Formatting utilities for PocketMMEX Reports.
 *
 * Reuses formatting primitives from balances.mjs and core.mjs.
 * Adds report-specific formatting for KPIs, charts and CSV export.
 */

import { esc, fmtDate } from "./core.mjs";
import { formatDecimal, decimal } from "./balances.mjs?v=20261218-initial-date-v1";

/**
 * Format a monetary value for report display.
 * Uses the currency's SCALE to determine decimal places.
 *
 * @param {number} value
 * @param {object|null} currency - Currency record from CURRENCYFORMATS_V1
 * @param {object} [options]
 * @param {boolean} [options.showSign] - Show +/- sign for positive/negative
 * @param {boolean} [options.showSymbol] - Show currency symbol prefix
 * @returns {string}
 */
function formatReportAmount(value, currency, options = {}) {
  if (!Number.isFinite(value)) return "—";

  const { showSign = false, showSymbol = true } = options;
  const symbol = showSymbol && currency
    ? `${currency.CURRENCY_SYMBOL || currency.CURRENCYNAME || ""} `
    : "";

  // Determine decimal places from currency SCALE
  const scale = Number(currency?.SCALE);
  const places = Number.isSafeInteger(scale) && scale > 0 && /^10*$/.test(String(scale))
    ? String(scale).length - 1
    : 2;

  const formatted = value.toLocaleString(undefined, {
    minimumFractionDigits: places,
    maximumFractionDigits: places
  });

  const sign = showSign && value > 0 ? "+" : "";
  return `${sign}${symbol}${formatted}`;
}

/**
 * Format a date range for display.
 *
 * @param {string} from - ISO date or empty
 * @param {string} through - ISO date or empty
 * @returns {string}
 */
function formatDateRange(from, through) {
  if (!from && !through) return "All time";
  if (from && !through) return `From ${fmtDate(from)}`;
  if (!from && through) return `Through ${fmtDate(through)}`;
  return `${fmtDate(from)} – ${fmtDate(through)}`;
}

/**
 * Format a month key (YYYY-MM) for display.
 *
 * @param {string} monthKey
 * @returns {string}
 */
function formatMonthLabel(monthKey) {
  if (!monthKey || monthKey.length < 7) return monthKey || "";
  const [year, month] = monthKey.split("-");
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, 1));
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", timeZone: "UTC" });
}

/**
 * Format a percentage for chart labels.
 *
 * @param {number} value
 * @param {number} total
 * @param {number} [decimals=1]
 * @returns {string}
 */
function formatPercent(value, total, decimals = 1) {
  if (!Number.isFinite(value) || !Number.isFinite(total) || total === 0) return "0%";
  const pct = (value / total) * 100;
  return `${pct.toFixed(decimals)}%`;
}

/**
 * Sanitize a string for CSV export, protecting against formula injection.
 *
 * CSV Formula Injection: values starting with =, +, -, @, tab, or carriage return
 * can be interpreted as formulas by spreadsheet applications.
 *
 * @param {string} value
 * @returns {string}
 */
function sanitizeCsvField(value) {
  const str = String(value ?? "");
  // If the value starts with a dangerous character, prefix with a single quote
  // (standard CSV escape for formula injection prevention)
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  // Escape double quotes by doubling them
  return str.replace(/"/g, '""');
}

/**
 * Generate CSV content from columns and rows.
 *
 * @param {Array<{ key: string, label: string }>} columns
 * @param {Array<object>} rows
 * @param {object} [options]
 * @param {function} [options.formatters] - Map of column key → formatter function
 * @returns {string}
 */
function generateCsv(columns, rows, options = {}) {
  const { formatters = {} } = options;

  const header = columns.map(c => `"${sanitizeCsvField(c.label)}"`).join(",");
  const body = rows.map(row =>
    columns.map(c => {
      const formatter = formatters[c.key];
      const value = formatter ? formatter(row[c.key]) : row[c.key];
      return `"${sanitizeCsvField(value)}"`;
    }).join(",")
  ).join("\n");

  return header + "\n" + body;
}

/**
 * Trigger a CSV file download in the browser.
 *
 * @param {string} content - CSV content
 * @param {string} filename - Download filename
 */
function downloadCsv(content, filename) {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export {
  formatReportAmount,
  formatDateRange,
  formatMonthLabel,
  formatPercent,
  sanitizeCsvField,
  generateCsv,
  downloadCsv
};