/**
 * Reports view for PocketMMEX.
 *
 * Handles navigation between reports, shared filters, and rendering
 * of report content (KPIs, charts, tables).
 */

import { state, $, esc, setStatus, setView } from "./core.mjs";
import { renderMiniOverview } from "./summary.mjs?v=20261230-reports-v1";
import { listReports, getReport, executeReport } from "./report-engine.mjs?v=20261230-reports-v1";
import { formatReportAmount, formatDateRange, generateCsv, downloadCsv } from "./report-format.mjs?v=20261230-reports-v1";
import { renderGroupedBarChart, renderHorizontalBarChart, renderDonutChart, renderLineChart } from "./report-charts.mjs?v=20261230-reports-v1";
import { trackReportViewed, trackReportExported } from "./analytics.mjs?v=20261230-reports-v1";

let currentReportId = "summary";
let filterState = { from: "", through: "", accountId: "", categoryId: "" };

// ── Initialization ──────────────────────────────────────────────────────────

function initReports() {
  renderReportList();
  populateFilterAccounts();
  populateFilterCategories();

  // Bind filter change events
  $("reportFrom")?.addEventListener("change", onFilterChange);
  $("reportThrough")?.addEventListener("change", onFilterChange);
  $("reportAccount")?.addEventListener("change", onFilterChange);
  $("reportCategory")?.addEventListener("change", onFilterChange);
  $("reportIncludeClosed")?.addEventListener("change", onFilterChange);
  $("clearReportFilters")?.addEventListener("click", clearFilters);

  // Bind export button
  $("exportReportCsv")?.addEventListener("click", onExportCsv);

  // Default date range: current month
  const now = new Date();
  const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  $("reportFrom").value = toIsoDate(firstDay);
  $("reportThrough").value = toIsoDate(lastDay);
  filterState.from = $("reportFrom").value;
  filterState.through = $("reportThrough").value;
  filterState.includeClosed = false;

  renderReport();
}

function toIsoDate(date) {
  return date.toISOString().slice(0, 10);
}

// ── Report list navigation ──────────────────────────────────────────────────

function renderReportList() {
  const groups = listReports();
  const nav = $("reportsNav");
  if (!nav) return;

  let html = "";
  for (const [category, reports] of groups) {
    html += `<div class="reports-category"><span class="reports-category-label">${esc(category)}</span><div class="reports-items">`;
    for (const report of reports) {
      const active = report.id === currentReportId ? " active" : "";
      html += `<button type="button" class="report-item${active}" data-report-id="${esc(report.id)}" title="${esc(report.description)}">${esc(report.label)}</button>`;
    }
    html += `</div></div>`;
  }
  nav.innerHTML = html;

  // Bind click events
  nav.querySelectorAll(".report-item").forEach(btn => {
    btn.addEventListener("click", () => selectReport(btn.dataset.reportId));
  });
}

function selectReport(reportId) {
  currentReportId = reportId;
  renderReportList();
  populateFilterAccounts();
  updateFilterVisibility();
  renderReport();
  trackReportViewed(reportId);
}

// ── Filter management ───────────────────────────────────────────────────────

function onFilterChange() {
  filterState.from = $("reportFrom").value;
  filterState.through = $("reportThrough").value;
  filterState.accountId = $("reportAccount").value;
  filterState.categoryId = $("reportCategory").value;
  filterState.includeClosed = $("reportIncludeClosed")?.checked || false;
  renderReport();
}

function clearFilters() {
  $("reportFrom").value = "";
  $("reportThrough").value = "";
  $("reportAccount").value = "";
  $("reportCategory").value = "";
  $("reportIncludeClosed").checked = false;
  filterState = { from: "", through: "", accountId: "", categoryId: "", includeClosed: false };
  renderReport();
}

function populateFilterAccounts() {
  const select = $("reportAccount");
  if (!select) return;
  const selected = select.value;
  const report = getReport(currentReportId);
  const allowed = report?.accountTypes ? new Set(report.accountTypes.map(type => type.toLowerCase())) : null;
  const accounts = allowed
    ? state.accounts.filter(account => allowed.has(String(account.ACCOUNTTYPE || "").trim().toLowerCase()))
    : state.accounts;
  select.innerHTML = '<option value="">All accounts</option>' +
    accounts.map(a => `<option value="${esc(a.ACCOUNTID)}">${esc(a.ACCOUNTNAME)}</option>`).join("");
  select.value = accounts.some(account => String(account.ACCOUNTID) === selected) ? selected : "";
}

function populateFilterCategories() {
  const select = $("reportCategory");
  if (!select) return;
  const activeCategories = state.categories.filter(c => Number(c.ACTIVE) !== 0);
  select.innerHTML = '<option value="">All categories</option>' +
    activeCategories.map(c => {
      const path = categoryPathSafe(c.CATEGID);
      return `<option value="${esc(c.CATEGID)}">${esc(path)}</option>`;
    }).join("");
}

function categoryPathSafe(categoryId) {
  // Simple inline path builder to avoid circular import
  const cat = state.categories.find(c => String(c.CATEGID) === String(categoryId));
  if (!cat) return String(categoryId);
  const parts = [cat.CATEGNAME];
  let current = cat;
  let depth = 0;
  while (Number(current.PARENTID) > 0 && depth < 10) {
    current = state.categories.find(c => String(c.CATEGID) === String(current.PARENTID));
    if (!current) break;
    parts.unshift(current.CATEGNAME);
    depth++;
  }
  return parts.join(" > ");
}

function updateFilterVisibility() {
  const report = getReport(currentReportId);
  if (!report) return;

  const categoryFilter = $("reportCategory")?.closest("label");
  const accountFilter = $("reportAccount")?.closest("label");
  const dateFilterFrom = $("reportFrom")?.closest("label");
  const dateFilterThrough = $("reportThrough")?.closest("label");
  const includeClosedLabel = $("reportIncludeClosedLabel");

  if (categoryFilter) categoryFilter.style.display = report.supportsCategoryFilter ? "" : "none";
  if (accountFilter) accountFilter.style.display = report.supportsAccountFilter ? "" : "none";
  if (dateFilterFrom) dateFilterFrom.style.display = report.supportsDateRange ? "" : "none";
  if (dateFilterThrough) dateFilterThrough.style.display = report.supportsDateRange ? "" : "none";
  if (includeClosedLabel) includeClosedLabel.style.display = report.id === "account-summary" ? "" : "none";
}

// ── Report rendering ────────────────────────────────────────────────────────

function renderReport() {
  const content = $("reportContent");
  if (!content) return;

  const result = executeReport(currentReportId, filterState);

  if (result.error) {
    content.innerHTML = `<div class="card"><p class="error">${esc(result.error)}</p></div>`;
    return;
  }

  let html = "";

  // KPIs
  if (result.kpis?.length) {
    html += '<div class="mini-overview" id="reportKpis">';
    for (const kpi of result.kpis) {
      const tone = kpi.tone ? ` data-tone="${esc(kpi.tone)}"` : "";
      html += `<div class="mini-stat"${tone}><span class="mini-label">${esc(kpi.label)}</span><strong>${esc(kpi.value)}</strong></div>`;
    }
    html += '</div>';
  }

  // Sections
  for (const section of result.sections || []) {
    html += `<div class="card report-section"><h3>${esc(section.title)}</h3>`;

    if (section.type === "bar-chart" || section.type === "grouped-bar") {
      html += renderGroupedBarChart(section.data);
    } else if (section.type === "horizontal-bar-chart") {
      html += renderHorizontalBarChart(section.data);
    } else if (section.type === "donut-chart") {
      html += renderDonutChart(section.data);
    } else if (section.type === "line-chart") {
      html += renderLineChart(section.data);
    } else if (section.type === "table") {
      html += renderTable(section.columns, section.rows);
    }

    html += '</div>';
  }

  // Notes
  if (result.notes?.length) {
    html += '<div class="report-notes muted hint">';
    for (const note of result.notes) {
      html += `<p>${esc(note)}</p>`;
    }
    html += '</div>';
  }

  // Export button
  if (result.sections?.some(s => s.type === "table")) {
    html += '<div class="report-export"><button type="button" id="exportReportCsv" class="link-button">Export CSV</button></div>';
  }

  content.innerHTML = html;

  // Re-bind export button after render
  $("exportReportCsv")?.addEventListener("click", onExportCsv);
}

function renderTable(columns, rows) {
  if (!rows?.length) return '<p class="muted hint">No data.</p>';

  let html = '<div class="table-wrap"><table><thead><tr>';
  for (const col of columns) {
    const align = col.align === "num" ? ' class="num"' : "";
    html += `<th${align}>${esc(col.label)}</th>`;
  }
  html += '</tr></thead><tbody>';

  for (const row of rows) {
    html += "<tr>";
    for (const col of columns) {
      const align = col.align === "num" ? ' class="num"' : "";
      html += `<td${align}>${esc(row[col.key] ?? "")}</td>`;
    }
    html += "</tr>";
  }

  html += '</tbody></table></div>';
  return html;
}

// ── CSV export ──────────────────────────────────────────────────────────────

function onExportCsv() {
  const result = executeReport(currentReportId, filterState);
  if (result.error || !result.sections) return;

  // Find the first table section
  const tableSection = result.sections.find(s => s.type === "table");
  if (!tableSection) return;

  const csv = generateCsv(tableSection.columns, tableSection.rows);
  const report = getReport(currentReportId);
  const filename = `${report?.id || "report"}-${filterState.from || "all"}-${filterState.through || "all"}.csv`;
  downloadCsv(csv, filename);
  trackReportExported(currentReportId);
}

// ── Workspace integration ───────────────────────────────────────────────────

/**
 * Called when the reports view becomes active.
 * Refreshes filter dropdowns and re-renders.
 */
function onReportsViewActive() {
  populateFilterAccounts();
  populateFilterCategories();
  updateFilterVisibility();
  renderReport();
}

export { initReports, renderReport, onReportsViewActive, selectReport };
