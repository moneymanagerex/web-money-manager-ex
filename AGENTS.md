# PocketMMEX — agent guide

## What this repo is
Two apps live in this repository, but only one is published:
- `PocketBaseWebApp/` — static ES-module frontend for PocketBase (the PocketMMEX app). This is what the GitHub Pages site (pocket.moneymanagerex.org) serves, from the repo root; root `index.html` redirects to `PocketBaseWebApp/`. No build step, no package.json.
- `WebApp/` — PHP app for transaction reminders; desktop sync via a GUID token; local SQLite. NOT included in the Pages deployment. Deployed separately (Apache/Docker, see `docs/deployment-ubuntu*.md`); version in `WebApp/configuration_system.php` (1.3.0).

Related repository: `database` (checkout as `../database`) — canonical MMEX v21 schema and seed data (`tables.sql`, `pocketbase/schema-import.json`, `pocketbase/defaults.json`).

## Cross-repository contract
- The database repo owns the canonical collection definitions and seed data. Never hand-edit the copies bundled in `PocketBaseWebApp/`.
- After changing the database repo, run `sh scripts/sync-pocketbase-schema.sh` from this root and commit both repos together; use `--check` to detect drift. Bundled files are committed so the frontend stays self-contained.
- Schema version is stored as `MMEX_SCHEMA_VERSION` in the `dbInfo` collection (currently `21`). The frontend refuses unversioned or unsupported instances until setup runs. `dbInfo` is writable by authenticated users — a compatibility marker, not a security or concurrency guarantee.

## Data-model invariants
- Collections keep MMEX integer business keys (`ACCOUNTID`, `TRANSID`, `CATEGID`, …) instead of PocketBase relation fields — shared with MMEX desktop and other clients. Do not convert to relations; resolve links client-side from loaded records.
- Every collection carries PocketBase system `created`/`updated` autodate fields (server-stamped, never back-filled). `updated` is the change cursor for future incremental sync.
- Access rules provide one shared dataset, not per-user isolation. Schema administration requires superuser.
- No automatic migrations. For a new schema version: explicit ordered migration from each supported prior version, preserve IDs and data, validate preconditions and results, bump the version only after success, test on restored backups. Never import the latest snapshot over an existing instance.
- Setup enables the PocketBase batch API (atomic desktop split-transaction uploads); large split groups must fit in one batch and are never split across requests.

## Behavioral invariants (do not regress)
- Amounts stored as PocketBase numbers; inputs that would lose decimal precision when converted to JS numbers are rejected.
- Balances exclude void/deleted/future transactions; cash balances only, no investment valuation.
- Assets are matched to their asset-type account by name (`ASSETNAME` = `ACCOUNTNAME`, case-insensitive); account currency is used; `ASSETS_V1.CURRENCYID` is ignored. Orphans are labeled and excluded from the base total.
- Base currency comes from `INFOTABLE_V1` (`INFONAME = "BASECURRENCYID"`). Changing it requires MMEX desktop (it also resets conversion rates and deletes currency history).
- Client-side guarded deletes and reference checks are not atomic — server unique indexes enforce collisions. Do not claim cross-device synchronization compatibility; the SUID contract is undefined.
- Schedule create/edit/delete/execute each write one `/api/batch` request (schedule + split rows + transaction), so PocketBase commits or rolls them back together. Occurrence idempotency relies on a deterministic transaction record id (`schedule-execution.mjs`), not a client-side query.
- Schedule recurrence follows the MMEX encoding: `REPEATS = mode * 100 + frequency`, `NUMOCCURRENCES = -1` for unlimited, and the "in/every N days|months" frequencies (11–14) store their interval in `NUMOCCURRENCES`. Do not invent new frequency numbers.
- Schedules are disabled with the MMEX `Void` status (`STATUS = "V"`), never with a made-up status; the legacy PocketMMEX value `"Off"` is still read as disabled.
- Cache busting: bump the `?v=` query strings in the HTML and module imports when updating modules; keep one version string across modules so ES module instances are not duplicated.

## Commands
- Frontend tests: `node --test tests/mmex/frontend.test.js tests/mmex/schedule-*.test.js` (repo root)
- Schema drift check: `sh scripts/sync-pocketbase-schema.sh --check`
- Database repo tests (from database root): `node --test tests/pocketbase-schema.test.js` (needs Node.js and the SQLite CLI)

## Gotchas
- GitHub Pages deploys from the repo root (`/`), not `docs/`, and serves only `PocketBaseWebApp/` plus the root redirect page — never the PHP `WebApp/`. `docs/` holds deployment guides and `PocketBaseInvestments.md` only.
- `docs/CNAME` still exists alongside the root CNAME — a stale duplicate from the move. Flag it; do not silently delete tracked files.

## Git approval

- Agents may edit files, run tests, and review diffs autonomously.
- Before committing, summarize changes, test results, and `git status`, then **ask for explicit approval**.
- Commit only approved changes. Never include unrelated user changes.
- **Push requires separate explicit approval**, unless the user explicitly requested both commit and push.
- Never amend, force-push, reset, or discard user changes without explicit authorization.

Default workflow: **Implement → Test → Review → Ask → Commit → Ask → Push.**
