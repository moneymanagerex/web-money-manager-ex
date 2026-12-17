# PocketMMEX Reports v1 — Release Readiness Report

**Date**: 2026-12-17  
**Release**: Reports v1 (cache-bust version `20261217-reports-v1`)  
**Branch**: `master`  
**Deployment status**: **PREPARED — commit/push requires explicit approval; not yet deployed**

---

## 1. Tests Executed and Results

All results below are from tests actually executed on 2026-12-17 against the working tree.

### Release-related suites (the Reports release gate)

```
node --test tests/mmex/frontend.test.js tests/mmex/reports.test.js \
  tests/mmex/reports-integration.test.js tests/mmex/schedule-recurrence.test.js \
  tests/mmex/schedule-execution.test.js tests/mmex/analytics.test.js \
  tests/mmex/connection.test.js tests/mmex/currency.test.js
```

**Result: 131/131 pass, 0 fail.**

| Suite | Tests | Result |
|---|---|---|
| `frontend.test.js` | 43 | ✅ pass |
| `reports.test.js` (CSV security/formatting) | 7 | ✅ pass |
| `reports-integration.test.js` (data-correctness logic) | 26 | ✅ pass |
| `schedule-recurrence.test.js` + `schedule-execution.test.js` | 20 | ✅ pass |
| `analytics.test.js`, `connection.test.js`, `currency.test.js` | 35 | ✅ pass |

### Full `tests/mmex/` directory

```
node --test tests/mmex/*.test.js
→ tests 244, pass 238, fail 6
```

**The 6 failures are pre-existing on the clean `HEAD` (f974b50) and are unrelated to Reports.**
Verified by running `splits.test.js` and `transaction-display.test.js` in a temporary
worktree of unmodified HEAD: the same 6 tests fail there (2 in `splits.test.js`,
4 in `transaction-display.test.js`, all expecting an "Asset Transfer" label the
current code renders as "Transfer"). These are outside the AGENTS.md test command
and must not be attributed to or fixed as part of this release.

### Known test limitations (honest disclosure)

- `reports-integration.test.js` verifies the **financial-correctness logic** (filtering
  rules, split aggregation math, conversion math, closed-account semantics, CSV
  sanitization) using deterministic fixtures and re-implemented assertions rather than
  importing the ES modules directly (the app modules depend on DOM/browser state).
  It is **not** a substitute for the browser-level verification below.
- Unit tests alone do not prove production readiness; the browser QA section is the
  primary evidence for end-to-end correctness.

---

## 2. Browser QA — Executed Against a Local Staging Instance

A throwaway PocketBase 0.42.3 instance was created at `127.0.0.1:8091` with the
canonical schema (`schema-import.json`), seeded defaults, and **synthetic** data only
(no real financial data). The app was served from the repo and driven with Playwright.

### Financial correctness (all values hand-computed and matched exactly)

Fixture: 4 accounts (Checking USD, Savings USD, EUR Travel, Closed credit card),
12 transactions covering deposits, withdrawals, paired transfers, a split
transaction (200 Groceries + 100 Dining out), a 100 EUR withdrawal (BASECONVRATE 1.1),
a void transaction, a deleted transaction, a future-dated transaction, and one
uncategorized withdrawal.

| Check | Expected | Observed | Result |
|---|---|---|---|
| Summary income (Dec 2026) | 3,200.00 (future-dated excluded) | USD 3,200.00 | ✅ |
| Summary expenses | 597.50 = 85.50+42+60+**110 EUR×1.1**+300 split-parent; transfers/void/deleted excluded | USD 597.50 | ✅ |
| Summary net | 2,602.50 | USD 2,602.50 | ✅ |
| Cash Flow transfers | 1,000.00 in / 1,000.00 out, excluded from net | matched | ✅ |
| Expenses by Category — Groceries | 285.50 = 85.50 + **200 split portion** | USD 285.50 | ✅ |
| Expenses by Category — Dining out | 252.00 = 42 + 110 + 100 split portion | USD 252.00 | ✅ |
| Uncategorized KPI | 60.00 (597.50 − 537.50 categorized) | USD 60.00 | ✅ |
| Category filter = Groceries | 285.50, uncategorized 0.00 | matched | ✅ |
| Account filter = EUR Travel | 110.00 (100 EUR × 1.1) | USD 110.00 | ✅ |
| Account Summary balances | Checking 3,712.50 / Savings 5,000.00 / EUR 100 (→110 USD) | matched | ✅ |
| Account Summary total (closed excluded) | 8,822.50 | USD 8,822.50 | ✅ |
| Account Summary total (closed included) | 8,572.50 (closed −250 added) | USD 8,572.50 | ✅ |

### UI / integration checks

- ✅ All six reports render (Summary, Income vs Expenses, Cash Flow, Account Summary,
  Expenses by Category, Income by Category); KPIs, charts (SVG) and tables present.
- ✅ Date range, account, category filters and "Clear filters" work.
- ✅ "Include closed accounts" checkbox appears **only** on Account Summary; toggling
  updates the table and total as shown above.
- ✅ CSV export downloads a file with correct escaped content
  (`"Food > Groceries","USD 285.50","2","100.0%"`).
- ✅ Mobile layout (390×844) renders without overlap (screenshot captured).
- ✅ Existing views unaffected: Overview, Accounts (4 rows), Transactions, Investments
  all render normally.
- ✅ Browser console: no JS errors, no failed network requests (only the expected
  Amplitude "No remote config" message, which occurs without analytics configuration).

### Feature flag verification (executed)

- `FEATURE_FLAGS.reports = false` → Reports nav item hidden; programmatic activation
  of `setView("reports")` is redirected to the dashboard; `view-reports` never becomes
  active; rest of the app works normally.
- `FEATURE_FLAGS.reports = true` → Reports nav item and view restored.

---

## 3. Feature Flag

- Location: `PocketBaseWebApp/src/core.mjs` — `const FEATURE_FLAGS={ reports: true };`
- Default: **enabled**.
- Effect when disabled: nav item hidden (workspace.mjs) and `setView()` refuses the
  reports view (core.mjs). No data is touched; Reports is read-only regardless.
- No external configuration service; a redeploy of the static assets is the switch.

## 4. Analytics Privacy (verified in code)

- Event naming decision: the release uses **`report_viewed`** and **`report_exported`**
  (not `reports_viewed`/`report_type_selected`). Rationale: consistent with the existing
  `tab_viewed` singular-event convention, and `report_viewed` fires with the specific
  `report_id` on every report selection — subsuming "report type selected" without a
  second event or double counting.
- `report_viewed` → `{ report_id }` only.
- `report_exported` → `{ report_id }` only (added this release).
- No amounts, filters, account names, category names or payee names are transmitted.
- Export event fires only after a successful `downloadCsv()` call.

## 5. Rollback Procedure

1. **Disable Reports (preferred, minutes):** set `FEATURE_FLAGS.reports = false` in
   `PocketBaseWebApp/src/core.mjs`, bump the `?v=` version string in `index.html` and
   `src/*.mjs` (single string, repo convention), commit and push. GitHub Pages
   redeploys from `master` root. No database migration; no financial data affected.
2. **Full revert (if needed):** `git revert` the release commit(s) and push. The
   Reports module is purely additive (5 new files + wiring); reverting cannot affect
   stored data.
3. **Post-rollback verification:** load the app, confirm Accounts/Transactions/
   Investments/Overview render, confirm the Reports nav item is absent, and confirm
   no console errors.

## 6. Known Limitations

1. **Account Summary balances are current (today), not as-of the Through date.**
   The date filter does not rewind balances; this is labeled in the report notes.
2. **No investment toggle in category reports** — investment-linked transactions are
   always excluded from income/expense category reports.
3. **Category filter hides uncategorized transactions** (by design; the Uncategorized
   KPI shows 0.00 while a filter is active).
4. **Chart primitives assume non-negative values** for bar charts; current reports
   never emit negative series (net flow is tabular). Generic charts would need a
   signed-scale rework before exposing negatives.
5. **Conversion uses static `BASECONVRATE`**, not historical rates; unconvertible
   amounts are excluded and counted.
6. **Performance with 10k+ transactions was not load-tested**; data loads through the
   existing paginated `fetchRecords` path.

## 7. Outstanding Manual Actions

- [ ] **Approval to commit** the release (per AGENTS.md git approval policy).
- [ ] **Approval to push** to `master` (GitHub Pages deploys from root — this is the
      production deployment step; it has NOT been done).
- [ ] Post-deploy smoke test on `https://pocket.moneymanagerex.org` (load app, open
      Reports, verify nav and one report, check console).
- [ ] Decide separately whether to fix the 6 pre-existing `splits`/`transaction-display`
      test failures on `master` (unrelated to this release).

## 8. Deployment Status

**NOT DEPLOYED.** The release is fully prepared, tested, and browser-verified
against a local staging instance, but no commit or push has been made. Production
deployment = commit + push to `master` (GitHub Pages), both of which require
explicit approval per the repository's git policy.

**Deployment revision**: pending — will be the release commit SHA on `master`
(current HEAD before release: `f974b50`).