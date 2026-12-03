# PocketMMEX — agent guide

## What this repo is
Two apps live in this repository, but only one is published:
- `PocketBaseWebApp/` — static ES-module frontend for PocketBase (the PocketMMEX app). This is what the GitHub Pages site (pocket.moneymanagerex.org) serves, from the repo root; root `index.html` redirects to `PocketBaseWebApp/`. No build step, no package.json.
- `WebApp/` — PHP app for transaction reminders; desktop sync via a GUID token; local SQLite. NOT included in the Pages deployment. Deployed separately (Apache/Docker, see `docs/deployment-ubuntu*.md`); version in `WebApp/configuration_system.php` (1.2.3).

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
- Cache busting: bump the `?v=` query strings in the HTML and module imports when updating modules.

## Commands
- Frontend tests: `node --test tests/mmex/frontend.test.js` (repo root)
- Schema drift check: `sh scripts/sync-pocketbase-schema.sh --check`
- Database repo tests (from database root): `node --test tests/pocketbase-schema.test.js` (needs Node.js and the SQLite CLI)

## Gotchas
- GitHub Pages deploys from the repo root (`/`), not `docs/`, and serves only `PocketBaseWebApp/` plus the root redirect page — never the PHP `WebApp/`. `docs/` holds deployment guides and `PocketBaseInvestments.md` only.
- `docs/CNAME` still exists alongside the root CNAME — a stale duplicate from the move. Flag it; do not silently delete tracked files.
