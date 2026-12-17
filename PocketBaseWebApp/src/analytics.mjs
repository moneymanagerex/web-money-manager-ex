// Lightweight analytics abstraction for tab-level navigation tracking.
// The Amplitude Unified SDK is initialized in index.html via ESM import.
// This module communicates with it via window.__amplitudeTrack.
// Every call is guarded so analytics failures never interrupt navigation.

const VIEW_TO_TAB = {
  dashboard: "overview",
  accounts: "accounts",
  transactions: "transactions",
  schedules: "schedules",
  investments: "investments",
  reports: "reports",
  categories: "categories",
  payees: "payees",
  currencies: "currencies"
};

let previousTab = null;
let trackFn = null;
let pendingView = null;

/**
 * Attempt to bind to the Amplitude track function exposed on window.
 * Called by initAmplitude() in app.mjs, and also retried on the
 * "amplitude-ready" event that index.html dispatches after SDK init.
 * @returns {boolean} true if a track function was found.
 */
export function initAmplitude() {
  const fn = window.__amplitudeTrack;
  if (!fn || typeof fn !== "function") return false;
  trackFn = fn;
  // Replay the first tab view that was pending before the SDK was ready.
  if (pendingView) {
    const view = pendingView;
    pendingView = null;
    trackTabViewed(view);
  }
  return true;
}

/**
 * Track a tab view. Called from setView() on every navigation.
 * @param {string} viewId - The internal view identifier (e.g. "dashboard").
 */
export function trackTabViewed(viewId) {
  try {
    const tabName = VIEW_TO_TAB[viewId];
    if (!tabName) return; // Unknown view — skip.
    if (tabName === previousTab) return; // No-op: same tab (click on active tab, re-render).
    if (!trackFn) {
      // SDK not ready yet — remember the first view to replay on init.
      pendingView = viewId;
      return;
    }
    const previous = previousTab;
    previousTab = tabName;
    const props = {
      tab_name: tabName,
      previous_tab: previous || undefined
    };
    // Capture deployment hostname (no port, path, query, or fragment).
    // Not an identity or instance identifier — just the serving domain.
    try {
      props.deployment_domain = window.location.hostname || undefined;
    } catch { /* hostname unavailable */ }
    trackFn("tab_viewed", props);
  } catch {
    // Analytics must never throw into navigation.
  }
}

/**
 * Reset tracking state. Called on logout so next login starts fresh.
 */
export function resetAnalytics() {
  previousTab = null;
  pendingView = null;
}

/**
 * Track a specific report being viewed.
 * Only reports the report ID — no financial data, amounts or filters.
 * @param {string} reportId - The report identifier (e.g. "summary", "cash-flow")
 */
export function trackReportViewed(reportId) {
  try {
    if (!trackFn) return;
    trackFn("report_viewed", { report_id: reportId });
  } catch {
    // Analytics must never throw.
  }
}

/**
 * Track a report CSV export. Only the report ID is sent — never amounts,
 * filters, account names or category names.
 * @param {string} reportId - The report identifier (e.g. "summary", "cash-flow")
 */
export function trackReportExported(reportId) {
  try {
    if (!trackFn) return;
    trackFn("report_exported", { report_id: reportId });
  } catch {
    // Analytics must never throw.
  }
}