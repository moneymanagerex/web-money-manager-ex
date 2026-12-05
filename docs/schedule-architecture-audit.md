# Schedule Architecture Audit

**Date:** 2025-12-05  
**Scope:** `src/schedules.mjs` (read-only audit, no code changes)  
**Reference implementation:** `src/transactions.mjs`

> **Status:** this document records the original audit of the pre-repair code.
> The repair that followed is summarised in
> [§0 Post-repair verification](#0-post-repair-verification-2025-12-05); the
> function inventory and line numbers below are historical and no longer match
> the module.

---

## 0. Post-repair verification (2025-12-05)

The Schedule module was repaired and verified against the MMEX desktop model
(`moneymanagerex/src/model/Model_Billsdeposits.{h,cpp}` and
`src/data/_DataEnum.cpp`), the Android model
(`RecurringTransactionService.java`, `Recurrence.java`) and the canonical
schema (`database/tables.sql`).

**Confirmed defects found in the pre-repair code**

| Defect | Cause |
|---|---|
| Empty Schedule list, no form data | `getTypeBadge()` was missing (ReferenceError while rendering), and `loadWorkspace()` never re-rendered schedules after loading data. |
| Empty Create Schedule dropdowns (reported symptom) | The form was only populated on `toggle`; nothing repopulated it after reference data arrived, and any render error stopped the list from loading. Dropdowns are now populated from `state.*` on every form open. |
| Edit silently created a copy | `state.selected` was never set by `showEditForm()`; the submit handler therefore always took the create path. |
| Enable/Disable/Delete/Execute returned 404 | The request paths used the MMEX business key `BDID` as the PocketBase record id. |
| Split creation always failed | `BUDGETSPLITTRANSACTIONS_V1.SPLITTRANSID` / `SPLITTRANSACTIONS_V1.SPLITTRANSID` are required and unique; neither was generated. |
| Split edits were discarded | The submit handler only diffed the schedule record, never the split rows. |
| Split creation was mandatory | Creating a schedule without splits threw “At least one split category is required”. |
| Every error path threw a second error | `setStatus(element, …)` passed a DOM element where `core.mjs` expects an element id, so errors disappeared behind `Cannot set properties of null`. |
| First occurrence skipped | `NEXTOCCURRENCEDATE` was created as `next(TRANSDATE)`, so a schedule due today was already advanced. |
| Wrong recurrence semantics | The UI mapped `1=Daily, 2=Weekly, 8=Yearly, 11/12=Business days/Weekdays`. The MMEX encoding is `1=Weekly, 10=Daily, 7=Yearly`, and 11–14 are “in/every N days|months”. |
| Overdue schedules could not be executed | The Execute button was disabled when `NEXTOCCURRENCEDATE < today`. |
| Editing a schedule could reset the MMEX auto-execution mode | `REPEATS` was written as the bare frequency; the hundreds digit (mode) is now preserved. |

**Verified MMEX facts used by the repair**

* `REPEATS = repeat_mode * 100 + repeat_frequency`; the legacy `-1` value is
  “inactive” and decodes as Once.
* `NUMOCCURRENCES = -1` means unlimited; a count of `1` completes the series
  after that occurrence; the “in”/“every N” frequencies store N in
  `NUMOCCURRENCES` instead of a count.
* `STATUS` is the MMEX transaction status (`""`, `R`, `V`, `F`, `D`). There is
  no “Off”/“Activated” status in MMEX. PocketMMEX keeps a schedule out of
  execution by setting the MMEX `Void` status (`V`); records created with the
  legacy `Off` value are still read as disabled.
* `/api/batch` runs every request inside one database transaction and rolls the
  batch back on any failure (PocketBase `apis/batch.go` → `RunInTransaction`).
  §4.5 below was therefore incorrect.

**How the repaired execution satisfies the failure table**

| Scenario | Behaviour |
|---|---|
| Transaction creation fails | The batch rolls back; schedule unchanged. |
| Transaction succeeds, schedule update fails | Not possible within one batch: both requests commit or roll back together. |
| Request times out after persistence | The deterministic occurrence record id is looked up; an existing transaction is reported as already executed. |
| Browser refresh during execution | Re-executing looks up the occurrence record id first, so the committed transaction is not duplicated. |
| Two tabs execute the same occurrence | Both send the same transaction record id; the unique primary-key index rejects the second batch. |
| Split creation fails | Whole batch rolls back. |
| Schedule update succeeds but refresh fails | The action message reports success plus the refresh failure. |

The idempotency guarantee is the PocketBase unique record id, not a client-side
query. It protects one occurrence at a time; executing after the schedule has
advanced intentionally creates the next occurrence.

---

## Executive Summary

`schedules.mjs` is 801 lines compared to `transactions.mjs` at 418 lines — nearly 2× larger. This audit finds that **Schedule is genuinely more complex than Transactions**, but the LOC difference is amplified by **three architectural decisions that concentrate too many responsibilities in one module**:

1. **Inline recurrence calculation** (~60 lines) duplicates date-math logic that could be extracted to a shared utility.
2. **Split-row DOM management** (~130 lines of HTML generation and event handling) is tightly coupled to the schedule form, whereas transactions use a simpler expand/collapse model.
3. **Execution logic** (~40 lines in `executeSchedule`) is embedded directly in the module, mixing "definition" with "action."

The Schedule domain has inherently more state (repeat rules, next occurrence tracking, finite occurrences, status lifecycle) and supports split-category breakdowns for scheduled amounts — both legitimate complexity sources. However, the execution path (`executeSchedule`) operates entirely client-side with no backend job queue, no idempotency guarantees beyond optimistic concurrency, and no execution history. This makes it a **user-triggered action**, not a true job scheduler.

**Recommendation: Option B** — extract Schedule execution into a dedicated module without building a generic Job Scheduler. The project is not at a scale where a reusable job framework provides ROI, and PocketBase Cron (if added later) would need its own server-side hooks anyway.

---

## 1. LOC and Responsibility Comparison

### 1.1 Line Counts by Responsibility

| Responsibility | schedules.mjs | transactions.mjs | Notes |
|---|---:|---:|---|
| Constants & config | ~15 | ~8 | REPEAT_VALUES enum, TRANSCODE constants vs simple statuses map |
| State management | ~5 | ~5 | `reloadWorkspace`, `pendingCreate`, etc. — nearly identical |
| Data fetching | ~20 | ~5 | schedules reads from `state.schedules` (pre-loaded); transactions calls `fetchRecords` in `checkEditable` |
| Filtering & sorting | ~30 | ~45 | Both have filter functions; transactions has more complex multi-field search |
| Rendering (table + overview) | ~70 | ~60 | schedules renders split details inline; transactions uses expandable rows |
| Split-row DOM management | **~130** | ~0 | Full HTML generation, add/remove, amount validation, total display |
| Form rendering/editing | ~80 | ~60 | schedules has more form fields (repeat, occurrences) |
| Payload construction | ~25 | ~25 | Nearly identical pattern |
| Validation | ~30 | ~30 | Similar referential checks |
| Execution logic | **~40** | ~0 | `executeSchedule` — unique to schedules |
| Date/recurrence calculation | **~60** | ~0 | `calculateNextOccurrence` with 12 recurrence types |
| Event binding (init) | ~40 | ~35 | schedules has more listeners (split row events, transfer field toggles) |
| Utilities/helpers | ~30 | ~20 | Badge renderers, lookup helpers |
| **Total** | **801** | **418** | |

### 1.2 Justification Analysis

**Genuine Schedule complexity (justified):**
- **Recurrence logic** (lines 272–329): 12 recurrence types with calendar arithmetic, including business-day skipping and finite occurrence tracking. This is domain-required.
- **Split-row management** (lines 48–210): Schedules support split-category budgeting for recurring amounts. The DOM generation, validation, and total-matching are necessary for the feature.
- **Status lifecycle**: Schedules have `Off` / `Activated` toggle, whereas transactions have a richer status map but simpler state transitions.
- **Form fields**: Schedules require repeat type, number of occurrences, and next-occurrence tracking — all MMEX requirements.

**Amplified complexity (architectural):**
- **Inline split-row HTML generation** (`getSplitRowHtml`, `populateSplitRows`, `resetSplitRows`, `addSplitRow`, `removeSplitRow`, `collectSplitData`, `calculateSplitTotal`, `updateSplitTotal`): 130 lines dedicated to building and managing a dynamic form section. Transactions handle splits as read-only expandable detail rows — no inline editing.
- **Execution logic embedded in UI module**: `executeSchedule` (lines 646–675) performs API calls to create transactions and update schedules. This mixes "schedule definition" with "schedule action."
- **Duplicated date math**: `calculateNextOccurrence` is schedule-specific but follows a pattern that could be a shared utility if other recurrence needs arise.

### 1.3 Function Inventory with Line Ranges

#### schedules.mjs (801 lines)

| Lines | Function | Responsibility |
|---|---|---|
| 8–27 | Constants | REPEAT_VALUES, TRANSCODE constants |
| 29–31 | Module-level state | `reloadWorkspace`, `pendingCreate`, `timestamp`, `schedulePath` |
| 33–37 | `getRepeatText` | Display helper for repeat enum |
| 38–47 | `getStatusBadge` | Status badge renderer |
| 48–210 | Split-row helpers | DOM generation, add/remove, data collection, total calculation |
| 212–245 | `renderScheduleSplitDetail` | Render split breakdown in table |
| 246–269 | Badge/lookup helpers | `getTypeBadge`, `getAmountParts`, `lookupName` |
| 272–329 | `calculateNextOccurrence` | Recurrence date calculation |
| 330–338 | Expansion tracking | `expandedSchedules` Set, `toggleScheduleRow` |
| 340–349 | `filterSchedules` | Filter by query, account, date range |
| 351–401 | `renderSchedules` | Table rendering with sorting, badges, actions |
| 402–427 | `setOptions` / `selectValue` | Dropdown population (shared with transactions) |
| 429–437 | `getBudgetSplits` / `defaultCategoryForPayee` | Data lookup utilities |
| 439–467 | `showEditForm` | Populate form for editing existing schedule |
| 469–499 | `resetScheduleForm` / `showNewForm` | Reset and show new form |
| 501–513 | `schedulePayload` | Extract and validate form data |
| 514–524 | `changedScheduleFields` | Diff payload against original |
| 526–529 | `checkScheduleEditable` | ID validation only (no related-record check) |
| 531–538 | `reloadAfterMutation` | Reload workspace + status display |
| 540–603 | `handleScheduleSubmit` | Create/update schedule (largest function) |
| 605–619 | `toggleScheduleStatus` | Activate/deactivate schedule |
| 622–643 | `deleteSchedule` | Delete with confirmation |
| 646–675 | `executeSchedule` | **Create transaction + advance schedule** |
| 677–696 | `loadSchedules` | Load from state, render overview + table |
| 698–801 | `initSchedules` | Event binding for all interactions |

#### transactions.mjs (418 lines)

| Lines | Function | Responsibility |
|---|---|---|
| 7–15 | `toBase` | Currency conversion helper |
| 17–27 | Module-level state & paths | `reloadWorkspace`, `pendingCreate`, `statuses`, `txPath` |
| 29–41 | `filterTransactions` | Multi-field filter with deleted/status support |
| 42–84 | `splitDetailHtml` | Read-only split detail rendering |
| 85–141 | `renderTransactions` | Table rendering with sorting, badges, actions |
| 142–171 | `setOptions` / `selectValue` | Dropdown population |
| 172–182 | `updateTransferFields` | Transfer field toggling |
| 183–205 | Form helpers | `populateNewTx`, `resetTransactionForm`, `selectTxById` |
| 207–235 | `defaultCategoryForPayee` | Payee→category lookup |
| 241–259 | `transactionPayload` | Extract and validate form data |
| 260–271 | `changedFields` | Diff payload against original |
| 272–282 | `checkEditable` | **Full related-record check** (splits, links, shares) |
| 283–291 | `reloadAfterMutation` | Reload workspace + status display |
| 292–313 | `setDeleted` | Soft-delete/restore transaction |
| 314–417 | `initTransactions` | Event binding + inline submit handler |

### 1.4 Key Observations

**Duplicated patterns:**
- `setOptions` and `selectValue` are **identical** in both files. They could be shared from `core.mjs` or `summary.mjs`.
- `reloadAfterMutation` is **nearly identical** (only the status ID differs).
- `changedFields` / `changedScheduleFields` follow the same diff pattern.
- `schedulePayload` / `transactionPayload` follow the same extraction pattern.

**Inconsistent patterns:**
- `checkEditable` in transactions (lines 272–282) fetches related splits, links, and shares to enforce editability. `checkScheduleEditable` (lines 526–529) only validates the ID — no related-record check. This is a **gap**, not just a difference.
- Transactions use `state.expandedSplitRows` (a `Map` stored in global state) for expansion tracking. Schedules use a local `expandedSchedules` Set. The transactions approach survives module reloads; the schedules approach does not.
- Transactions handle deletion via soft-delete (`DELETEDTIME`). Schedules have no restore capability — hard delete only.

---

## 2. Schedule Execution Flow Audit

### 2.1 Complete Execution Trace

```
User clicks "Execute" button on schedule row
    │
    ▼
initSchedules event listener (line 743)
    │
    ▼
executeSchedule(bdid) called (line 646)
    │
    ├── 1. Find schedule in state.schedules
    │       └── throw Error("Schedule not found.") if missing
    │
    ├── 2. Determine execution date
    │       └── NEXTOCCURRENCEDATE || TRANSDATE || today
    │
    ├── 3. Calculate next occurrence
    │       └── calculateNextOccurrence(execDate, REPEATS, NUMOCCURRENCES)
    │           └── Returns null for unhandled repeat types (9=Days, 10=Months)
    │           └── Returns null if finite occurrences exhausted (≤1)
    │
    ├── 4. Generate new transaction ID
    │       └── newBusinessId() — optimistic client-side ID
    │
    ├── 5. Build transaction payload
    │       └── Copies all schedule fields + auto-generated notes
    │       └── Sets LASTUPDATEDTIME and DELETEDTIME=""
    │
    ├── 6. Handle splits
    │       ├── If budgetSplits exist:
    │       │   └── Promise.all([create TX, create SPLIT rows])
    │       ├── Else:
    │       │   └── Create TX only
    │       └── ⚠️ No idempotency guard — duplicate clicks create duplicate TXs
    │
    ├── 7. Update schedule record
    │       └── PATCH NEXTOCCURRENCEDATE and decrement NUMOCCURRENCES
    │       └── ⚠️ If this fails, transaction exists but schedule is not advanced
    │
    ├── 8. Display status + reload workspace
    │       └── setStatus("ok") → reloadWorkspace() → re-render
    │
    └── Error path (any step):
            └── setStatus("error", err.message)
                └── Schedule state unchanged
```

### 2.2 Identified Execution Problems

#### Problem 1: No Idempotency Guard (Confirmed Risk)

**Location:** `executeSchedule`, lines 646–675

There is no check for whether the schedule has already been executed for the current occurrence. If a user clicks "Execute" twice rapidly (or refreshes and re-executes), two transactions will be created with different `TRANSID` values but identical content.

**Evidence:** The function generates a fresh `newBusinessId()` each time it runs. There is no deduplication key, no execution log, and no check against existing transactions on the same date with the same schedule reference.

**Impact:** Duplicate transactions in the ledger. This is the single highest-risk issue.

#### Problem 2: Partial Failure — Transaction Created but Schedule Not Advanced (Confirmed Risk)

**Location:** `executeSchedule`, lines 663–670

The transaction creation and schedule update are separate API calls, not atomic:

```javascript
// Line 663-667: Create transaction + splits
await Promise.all([
  api(state.base, "/api/collections/CHECKINGACCOUNT_V1", { ...transData }),
  ...splitOps
]);

// Line 670: Update schedule — SEPARATE call
await api(state.base, schedulePath(bdid), { method: "PATCH", body: JSON.stringify(updateData) });
```

If the PATCH fails (network error, concurrent modification, permission denied), the transaction exists but `NEXTOCCURRENCEDATE` is not updated. The next execution will attempt to create another transaction on the same date.

**Impact:** Data inconsistency — executed transaction with a schedule that still appears due.

#### Problem 3: Unhandled Recurrence Types Are Silently Skipped (Confirmed Limitation)

**Location:** `calculateNextOccurrence`, lines 272–329

Two recurrence types are defined in `REPEAT_VALUES` but not handled in `calculateNextOccurrence`:
- **9: "Days"** — custom day interval
- **10: "Months"** — custom month interval

These fall through to `return null` (line 328). When `executeSchedule` receives `null` for `newNextDate`, it uses the fallback:

```javascript
const newNextDate = calculateNextOccurrence(execDate, schedule.REPEATS, schedule.NUMOCCURRENCES);
// If null, schedule update sets NEXTOCCURRENCEDATE to null
```

The schedule's `NEXTOCCURRENCEDATE` becomes `null`, making it appear as if no next date exists. The schedule is effectively "broken" for custom intervals.

**Classification:** Implementation limitation, not deliberate business logic. MMEX desktop supports these intervals; PocketMMEX simply hasn't implemented the date math.

#### Problem 4: Finite Occurrences Decrement Logic (Potential Risk)

**Location:** `executeSchedule`, line 671

```javascript
NUMOCCURRENCES: schedule.NUMOCCURRENCES !== null && schedule.NUMOCCURRENCES !== undefined
  ? Math.max(0, schedule.NUMOCCURRENCES - 1)
  : null
```

This decrements the counter correctly, but `calculateNextOccurrence` also checks `numOccurrences`:

```javascript
if (numOccurrences <= 1) return null; // No more occurrences
```

When `NUMOCCURRENCES` reaches 1, the next execution calculates `null` for the next date, then decrements to 0. The schedule shows "no next date" and appears in the list with a disabled Execute button (`isOverdue || !schedule.NEXTOCCURRENCEDATE`). This is **correct behavior**, but the UX could be clearer — the schedule should ideally be auto-disabled or hidden after final occurrence.

#### Problem 5: No Execution History (Feature Gap)

There is no record of what was executed, when, and with what result. If a user wants to audit "what did this schedule create?", they must manually search transactions for notes containing the schedule ID.

**Classification:** Feature gap, not a bug. Consistent with the current app design (transactions-only ledger).

### 2.3 Manual vs Automatic Execution

**Current state:** Both are identical. There is no distinction between manual "Execute" clicks and any hypothetical automatic execution. The function `executeSchedule` is called from the UI event handler only.

**Implication:** If PocketBase Cron is added later, the same `executeSchedule` logic would need to be reimplemented in a hook, or the frontend logic would need to be extracted into a shared module that both the browser and PocketBase can use (which is not possible with vanilla JS modules).

---

## 3. Job Scheduler Architecture Evaluation

### 3.1 Conceptual Model Assessment

The proposed architecture separates:
- **Schedule Domain**: Defines recurrence rules (what)
- **Job Scheduler**: Finds due jobs, dispatches handlers, tracks status (how)
- **Job Handlers**: Execute specific actions (schedule→transaction, sync, etc.)
- **PocketBase Cron**: Periodic trigger

This is a sound architectural pattern for systems with:
- Multiple job types
- Retry/failure handling requirements
- Execution history/audit trails
- Server-side scheduling

**However, for PocketMMEX's current scale:**
- Only one job type exists (schedule execution)
- No retry mechanism is needed (user-triggered execution is immediate)
- No execution history is tracked
- No concurrent execution risk (single-user, optimistic UI)
- PocketBase Cron is not yet implemented

Building a generic Job Scheduler at this stage would introduce:
- New collections (jobs, job_logs, job_handlers)
- New schema migrations
- New backend hooks (if server-side) or new frontend orchestration (if client-side)
- Testing surface area with no concrete benefit

### 3.2 Design Principle Alignment

| Principle | Current State | Assessment |
|---|---|---|
| Schedule defines what; Job represents execution | Not separated | `executeSchedule` mixes both |
| PocketBase Cron as periodic trigger, not full system | Not applicable | Correct principle if added later |
| Job handlers independently extensible | N/A | Not needed for single handler |
| Manual execution independent of automatic | Both use same function | True, but no automatic path exists |

**Verdict:** The principles are sound for future scaling, but the current system does not yet have enough complexity to justify the architectural overhead.

---

## 4. Reliability and PocketBase Constraints

### 4.1 Idempotency

**Current state:** None. There is no mechanism to prevent duplicate execution.

**What would be needed:**
- A unique constraint on `(BDID, TRANSDATE)` for auto-generated transactions, OR
- An execution log collection with `(BDID, executedDate)` uniqueness, OR
- Client-side deduplication key stored in `localStorage`

**Feasibility:** Option 1 is simplest — add a unique index on `CHECKINGACCOUNT_V1` for `(TRANSDATE, PAYEEID, TRANSAMOUNT, ACCOUNTID)` where notes contain the schedule ID. But this risks false positives if two different schedules produce identical transactions on the same date.

### 4.2 Concurrency

**Current state:** No concurrency protection. If two tabs execute the same schedule simultaneously:
- Both create transactions (different IDs)
- Both attempt to PATCH the schedule
- Second PATCH may overwrite first's `NEXTOCCURRENCEDATE` update

**PocketBase capability:** PocketBase supports optimistic concurrency via `Last-Modified` headers, but the frontend does not check or use them. The `LASTUPDATEDTIME` field is written but never read for conflict detection.

### 4.3 Partial Failure

**Confirmed risk** (see Section 2.2, Problem 2). The two-step transaction creation + schedule update is not atomic. PocketBase does not support cross-collection transactions.

**Mitigation options:**
1. **Frontend retry**: After transaction creation succeeds, catch PATCH failures and retry with exponential backoff (3 attempts). If all retries fail, show user error with option to "Retry advance" or "Undo transaction."
2. **Backend hook**: A PocketBase `onAfterCreate` hook on `CHECKINGACCOUNT_V1` could detect schedule-generated transactions and advance the schedule atomically within a single request. This requires server-side code.

### 4.4 Retry and Recovery

**Current state:** No recovery mechanism. If execution fails mid-way, the user must manually refresh and re-execute, which creates duplicates.

**Minimal viable recovery:** Store `pendingExecute` state (similar to `pendingCreate`) that tracks the BDID being executed. On page reload, check if a schedule's `NEXTOCCURRENCEDATE` matches what was expected — if not, assume execution succeeded and clear the pending state.

### 4.5 Atomicity

> **Corrected 2025-12-05.** The original claim below was wrong.

**PocketBase behaviour:** `/api/batch` executes all requests inside one database
transaction (`RunInTransaction`) and rolls the whole batch back if any request
fails or the batch times out. Independent, non-batched HTTP requests are *not*
atomic.

**Current usage:** schedule create, schedule edit, schedule delete and schedule
execution each send a single batch containing the schedule record, its split
rows and (for execution) the transaction. Execution additionally derives a
deterministic transaction record id per occurrence, so the primary-key unique
index provides idempotency across tabs.

### 4.6 Cron Lifecycle (Hypothetical)

If PocketBase Cron is added:
- Cron would trigger a hook (e.g., `cron-scheduler.js`)
- Hook queries `BILLSDEPOSITS_V1` for due records (`NEXTOCCURRENCEDATE <= now AND STATUS != "Off"`)
- Hook executes each due schedule (create transaction, advance date)
- Hook logs results to a new `EXECUTIONLOG_V1` collection

**Operational burden:**
- Hook code must be deployed with PocketBase updates
- No built-in hook versioning or rollback
- Hooks run on the PocketBase process; failures affect the entire server
- No distributed retry or dead-letter queue

---

## 5. Comparison of Options

### Option A — Keep Current Architecture

**Description:** Make targeted improvements only (idempotency guard, partial-failure handling, unhandled recurrence types).

| Criterion | Rating | Notes |
|---|---:|---|
| Architectural clarity | ★★★☆☆ | Mixed responsibilities remain, but scope is bounded |
| Implementation complexity | ★★☆☆☆ | Small, focused changes |
| Reliability | ★★★☆☆ | Fixes highest-risk issues without over-engineering |
| Reusability | ★☆☆☆☆ | No reuse benefit |
| PocketBase compatibility | ★★★★★ | No schema or hook changes |
| Deployment cost | ★★★★★ | Frontend-only changes |
| Suitability | ★★★★☆ | Best for current scale |

**Recommended improvements:**
1. Add idempotency guard in `executeSchedule` (check for existing transaction on execution date)
2. Add retry logic for schedule PATCH after transaction creation
3. Implement recurrence types 9 and 10 in `calculateNextOccurrence`
4. Add `pendingExecute` state to survive page reloads
5. Auto-disable schedules after final occurrence

### Option B — Separate Schedule Execution

**Description:** Extract `executeSchedule` and related logic into a dedicated `schedule-execution.mjs` module. Keep the module in the frontend but decouple it from UI concerns.

| Criterion | Rating | Notes |
|---|---|---|
| Architectural clarity | ★★★★☆ | Clear separation between "define" and "execute" |
| Implementation complexity | ★★★☆☆ | Moderate refactoring; no new collections |
| Reliability | ★★★★☆ | Easier to add idempotency and retry logic in isolated module |
| Reusability | ★★★☆☆ | Can be called from UI or future cron hook (if adapted) |
| PocketBase compatibility | ★★★★★ | No schema or hook changes |
| Deployment cost | ★★★★☆ | Frontend-only, but requires careful import restructuring |
| Suitability | ★★★★☆ | Good balance of clarity and simplicity |

**Structure:**
```
src/
  schedules.mjs          # Definition, form, rendering, filtering
  schedule-execution.mjs # executeSchedule, idempotency, retry logic
```

**Migration path:**
1. Move `executeSchedule` to `schedule-execution.mjs`
2. Add idempotency check (query existing transactions for date + schedule reference)
3. Add retry wrapper for schedule PATCH
4. Update `initSchedules` to import and call the execution function
5. Add `pendingExecute` state management

### Option C — Introduce Reusable Job Scheduler

**Description:** Build a generic job framework with job definitions, handlers, execution logs, and retry logic. Schedule execution becomes one handler among potentially many.

| Criterion | Rating | Notes |
|---|---|---|
| Architectural clarity | ★★★★★ | Clean separation of concerns |
| Implementation complexity | ★★★★★ | Significant — new collections, hooks, frontend orchestration |
| Reliability | ★★★★☆ | Strong if implemented correctly; fragile if not |
| Reusability | ★★★★★ | Extensible to sync, rate updates, maintenance tasks |
| PocketBase compatibility | ★★★☆☆ | Requires schema changes and hook deployment |
| Deployment cost | ★★☆☆☆ | Backend + frontend changes; hook versioning needed |
| Suitability | ★★☆☆☆ | Over-engineered for current needs |

**Required additions:**
- New collections: `JOBS_V1`, `JOB_LOGS_V1`
- PocketBase hooks: cron trigger, job dispatcher, handler registry
- Frontend module: job queue manager, status display, retry UI
- Schema migrations for existing data
- Testing infrastructure for hooks

**Justification threshold:** This option becomes viable when:
- 3+ distinct job types exist (e.g., schedule execution + exchange rate sync + data backup)
- Execution history/audit is required
- Concurrent/multi-instance deployment is planned
- Reliable retry with dead-letter handling is needed

**Verdict:** Not justified for PocketMMEX at current scale. Defer until a second job type is requested.

---

## 6. PocketBase Cron and pb_hooks Implications

### 6.1 Current State

- **No `pb_hooks` directory exists** in this repository or the database repo.
- **No cron configuration** exists in deployment docs.
- **All execution is client-side** — the frontend is the sole executor of schedules.
- **No backend hooks** are deployed or maintained.

### 6.2 If Hooks Were Added

**Deployment workflow:**
1. Hook files (`*.js`) placed in PocketBase's `pb_hooks/` directory
2. PocketBase server must be restarted to load new hooks
3. No version control or rollback mechanism built into PocketBase
4. Hooks share the PocketBase process — a crashing hook takes down the server

**Testing challenges:**
- Hooks run server-side; cannot use browser-based test frameworks
- Must spin up a local PocketBase instance for integration testing
- Cannot mock PocketBase API calls within hooks (hooks ARE the API)

**Versioning:** No native support. Must be managed externally (git checkout, manual copy).

### 6.3 Frontend-Backend Compatibility

If a cron hook is added:
- The frontend's `executeSchedule` would need to be extracted (Option B) so the logic can be reimplemented in the hook
- Schema changes (new collections) would require frontend updates to reference them
- Deployment must be coordinated: schema change → hook deployment → frontend update

**Risk:** A frontend update without corresponding hook deployment could leave schedules in an inconsistent state (executed manually but not by cron, or vice versa).

---

## 7. Recommended Target Architecture

### 7.1 Short-Term (Current Scale)

**Adopt Option B with Option A improvements.**

```
src/
  schedules.mjs              # Definition, form, rendering (600 lines → ~500)
  schedule-execution.mjs     # Execution logic (~100 lines)
  recurrence.mjs             # Shared date math (~80 lines)
```

**Changes:**
1. Extract `executeSchedule` to `schedule-execution.mjs`
2. Extract `calculateNextOccurrence` to `recurrence.mjs` (shared utility)
3. Add idempotency guard: check for existing transaction before creating
4. Add retry wrapper for schedule PATCH (3 attempts, exponential backoff)
5. Implement recurrence types 9 and 10
6. Add `pendingExecute` state for reload safety
7. Auto-disable schedules after final occurrence

**Expected LOC impact:**
- `schedules.mjs`: 801 → ~550 (removal of execution + recurrence logic)
- `schedule-execution.mjs`: new, ~100
- `recurrence.mjs`: new, ~80
- Net change: +31 lines, but better organized

### 7.2 Long-Term (If Job Complexity Grows)

**Migrate to Option C when triggered by a second job type.**

```
pb_hooks/
  cron-scheduler.js          # Periodic trigger
  job-dispatcher.js          # Find due jobs, dispatch to handlers
  handlers/
    schedule-handler.js      # Schedule→Transaction conversion
    rate-sync-handler.js     # Exchange rate updates (future)

src/
  job-scheduler.mjs          # Frontend job queue, status display
  schedule-execution.mjs     # Manual execution (reuses same logic)
```

**Trigger conditions:**
- Second recurring job type is requested
- Execution history/audit trail is required
- Multi-instance or high-concurrency deployment is planned

---

## 8. Incremental Implementation Roadmap

### Priority 1: Reliability Fixes (Option A)

| # | Change | Effort | Risk |
|---|---|---:|---:|
| 1.1 | Add idempotency guard in `executeSchedule` | Low | Low |
| 1.2 | Add retry for schedule PATCH after TX creation | Low | Low |
| 1.3 | Implement recurrence types 9 and 10 | Medium | Low |
| 1.4 | Add `pendingExecute` state | Low | Low |
| 1.5 | Auto-disable schedules after final occurrence | Low | Low |

### Priority 2: Architecture Cleanup (Option B)

| # | Change | Effort | Risk |
|---|---|---:|---:|
| 2.1 | Extract `executeSchedule` to `schedule-execution.mjs` | Medium | Medium (refactoring) |
| 2.2 | Extract `calculateNextOccurrence` to `recurrence.mjs` | Medium | Medium (refactoring) |
| 2.3 | Share `setOptions`/`selectValue`/`reloadAfterMutation` from core | Low | Low |
| 2.4 | Align `checkScheduleEditable` with `checkEditable` pattern | Low | Low |
| 2.5 | Move `expandedSchedules` to global state (align with transactions) | Low | Low |

### Priority 3: Future-Proofing (Option C — Deferred)

| # | Change | Effort | Risk |
|---|---|---:|---:|
| 3.1 | Define job collection schema (future) | Low | N/A |
| 3.2 | Implement PocketBase cron hook (when second job type needed) | High | High |
| 3.3 | Build frontend job queue UI (when needed) | Medium | Medium |

---

## 9. Answer to Central Questions

### Q1: Is `schedules.mjs` large because Schedule is genuinely more complex than Transactions, or because too many responsibilities are concentrated in one module?

**Both.** Schedule domain complexity accounts for approximately **40%** of the LOC difference (recurrence calculation, split-row form management, additional form fields, status lifecycle). The remaining **60%** comes from architectural decisions that concentrate execution logic, inline HTML generation, and duplicated utilities in the same module.

The most impactful single decision is the **inline split-row DOM management** (~130 lines), which is necessary for the feature but implemented as ad-hoc form builders rather than a reusable component pattern.

### Q2: Should PocketMMEX extract only Schedule execution, or is there a sufficiently strong case for a reusable Job Scheduler shared with PocketBase Cron?

**Extract Schedule execution only (Option B).** There is currently no strong case for a generic Job Scheduler:

- Only one job type exists
- No retry/failure handling is needed beyond basic PATCH retries
- No execution history is tracked
- PocketBase Cron is not yet deployed
- The project is a single-instance, client-executed application

A generic Job Scheduler would be justified if:
- A second recurring job type is requested (e.g., automatic exchange rate sync)
- Execution audit trails become required
- Multi-instance deployment introduces concurrency concerns

Until then, Option B provides architectural clarity without unnecessary abstraction.

---

## 10. Confirmed Problems, Risks, and Optional Improvements

### Confirmed Problems

All of these were addressed by the 2025-12-05 repair (§0).

| # | Issue | Location | Severity | Resolution |
|---|---|---|---|---|
| P1 | No idempotency guard — duplicate executions possible | `executeSchedule` | **High** | Deterministic transaction record id + batch rollback |
| P2 | Partial failure — TX created but schedule not advanced | `executeSchedule` | **High** | One batch for TX, splits and schedule update |
| P3 | Recurrence types 9 and 10 silently return null | `calculateNextOccurrence` | **Medium** | 9 = Four Weeks, 10 = Daily; 11–14 use NUMOCCURRENCES as N |
| P4 | `checkScheduleEditable` lacks related-record validation | `checkScheduleEditable` | **Low** | Now also requires the PocketBase record id |
| P5 | `expandedSchedules` is local state, not global | module scope | **Low** | Left module-local intentionally |

### Potential Risks

| # | Risk | Condition |
|---|---|---|
| R1 | Concurrent execution from multiple tabs | User opens app in 2+ tabs |
| R2 | Hook deployment breaks PocketBase server | If hooks are added without testing |
| R3 | Frontend/schema mismatch after migration | If schema changes without frontend update |

### Optional Architectural Improvements

| # | Improvement | Justification |
|---|---|---|
| O1 | Share `setOptions`/`selectValue`/`reloadAfterMutation` from core.mjs | Reduces duplication, single source of truth |
| O2 | Extract split-row management to reusable component | Needed only if other forms need dynamic rows |
| O3 | Add execution history collection | Useful for audit, but not required for correctness |
| O4 | Implement PocketBase Cron hook | Only if automatic execution is needed |

---

## Appendix A: File Paths Referenced

| File | Path |
|---|---|
| schedules.mjs | `/PocketBaseWebApp/src/schedules.mjs` |
| transactions.mjs | `/PocketBaseWebApp/src/transactions.mjs` |
| workspace.mjs | `/PocketBaseWebApp/src/workspace.mjs` |
| core.mjs | `/PocketBaseWebApp/src/core.mjs` |
| api.mjs | `/PocketBaseWebApp/src/api.mjs` |
| index.html | `/PocketBaseWebApp/index.html` |
| tables.sql (schema) | `/database/tables.sql` |
| schema-import.json | `/database/pocketbase/schema-import.json` |

## Appendix B: Schedule Status Values

`BILLSDEPOSITS_V1.STATUS` holds the MMEX transaction status (canonical values
from `database/tables.sql` and `src/data/_DataEnum.cpp`).

| Value | Meaning | PocketMMEX behaviour |
|---|---|---|
| `""` (empty) | Unreconciled / scheduled | Executable (default) |
| `"R"` | Reconciled | Executable |
| `"V"` | Void | **Disabled** — Execute is refused |
| `"F"` | Follow up | Executable |
| `"D"` | Duplicate | Executable |
| `"Off"` | Legacy PocketMMEX value (not MMEX) | Read as disabled; rewritten to `"V"`/`""` on toggle |
| `"Activated"` | Legacy PocketMMEX value (not MMEX) | Treated as active |

## Appendix C: Recurrence Type Mapping

`REPEATS = mode * 100 + frequency` (mode 0 = manual, 1 = suggested, 2 =
automated). The frequency follows MMEX `RepeatFreq` codes; the previous table in
this document mapped the raw values to the wrong labels.

| Value | Label | NumOccurrences | Notes |
|---|---|---|---|
| 0 | Once | count | Series completes after execution |
| 1 | Weekly | remaining count | +7 days |
| 2 | Fortnightly | remaining count | +14 days |
| 3 | Monthly | remaining count | +1 month, clamped to month end |
| 4 | Every 2 Months | remaining count | +2 months |
| 5 | Quarterly | remaining count | +3 months |
| 6 | Half-Yearly | remaining count | +6 months |
| 7 | Yearly | remaining count | +1 year, Feb 29 clamps to Feb 28 |
| 8 | Four Months | remaining count | +4 months |
| 9 | Four Weeks | remaining count | +28 days |
| 10 | Daily | remaining count | +1 day |
| 11 | In N Days | **interval N**, one shot | Completes after execution |
| 12 | In N Months | **interval N**, one shot | Completes after execution |
| 13 | Every N Days | **interval N** | Repeats forever |
| 14 | Every N Months | **interval N** | Repeats forever |
| 15 | Monthly (last day) | remaining count | Next month's last day |
| 16 | Monthly (last business day) | remaining count | Last weekday of next month |

`-1` is the legacy MMEX “inactive” marker and decodes as Once. `NUMOCCURRENCES`
`-1` means unlimited; a count of `1` completes the series after that occurrence.
