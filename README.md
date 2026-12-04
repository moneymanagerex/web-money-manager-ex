# Money Manager EX Web Apps

This repository contains two web applications for Money Manager EX:

- **PHP WebApp** (`WebApp/`) — records transaction reminders from a browser on any device and synchronizes them with the Money Manager EX desktop application over a GUID token. The desktop app can download transactions and keep the WebApp's account, payee, and category lists in sync. It stores its data in a local SQLite database and does not require a separate database server.
- **PocketBase WebApp** (`PocketBaseWebApp/`) — a static ES-module frontend for a self-hosted PocketBase instance, published on GitHub Pages at [pocket.moneymanagerex.org](https://pocket.moneymanagerex.org). See the [PocketBase WebApp](#pocketbase-webapp) section below.

The sections below cover the PHP WebApp unless noted otherwise.

## PocketBase WebApp

The separate [PocketBase WebApp](PocketBaseWebApp/) is a static frontend for PocketBase — no build step, self-contained in `PocketBaseWebApp/`. It is served by GitHub Pages from the repository root (the root page redirects to `PocketBaseWebApp/`) and can also be self-hosted over HTTPS. It requires a reachable PocketBase instance and uses the shared MMEX schema version 21: accounts, transactions, categories, payees, currencies, assets, and investments. The included access rules provide one shared dataset — every authenticated user can read and modify it — so use a private instance with trusted accounts. It does not replace the PHP WebApp or implement its desktop synchronization protocol. See the [setup and deployment guide](PocketBaseWebApp/README.md).

## Requirements

- A web server with PHP and the `PDO_SQLite` extension enabled.
- The PHP/web-server process must be able to create and update `configuration_user.php` and `MMEX_New_Transaction.db` in the application directory, and write files in `attachments/`.
- A modern HTML5-compatible browser. The interface is optimized for portrait mobile screens.

Use a PHP release that is still supported by your operating system. The repository's Dockerfile uses PHP 8.3; keep the image updated with current PHP 8.3 security patches.

## Installation

For detailed Ubuntu 24.04/PHP 8.3 instructions, see the [Apache deployment guide](docs/deployment-ubuntu.md) or the [Nginx + PHP-FPM deployment guide](docs/deployment-ubuntu-nginx.md). Both cover SQLite, file permissions, HTTPS, first-run setup, backups, and upgrades.

For another hosting environment, deploy the contents of `WebApp/` as the web root, ensure the requirements above are met, and protect the configuration file, SQLite database, and attachments from direct web access. Configure HTTPS before entering credentials or synchronizing financial data.

## Docker

The included Dockerfile can be used for a local preview:

```sh
docker build -t webmmx:latest .
mkdir -p data
chmod 777 data
docker run --rm -v data:/data -p 8080:80 webmmx:latest
```

Open `http://localhost:8080`. The database and attachments are stored under `./data` on the host. You may change the directory, but then you should also change the rights (777 is just for easy access on the first run). Do not use this Dockerfile as-is for a public or persistent installation.

## First-run and desktop setup

1. Open the WebApp URL in a browser. On a new installation, the app sends you to Settings.
2. Keep authentication enabled and set a unique username and strong password. Keep the generated desktop GUID; it is the token used by desktop synchronization.
3. Save the settings and use the URL and GUID shown by the WebApp's Guide page in the desktop app under **Options → Network → WebApp Settings**.
4. In the desktop app, choose **Tools → Refresh WebApp** to populate the WebApp with the desktop account, payee, and category data.

Treat the GUID as a secret. Use HTTPS for the WebApp URL and do not publish the GUID.

## Upgrading and backups

Back up the installation before upgrading. Preserve `configuration_user.php`, `MMEX_New_Transaction.db`, and the contents of `attachments/`; replace the application files with the new release without deleting those data files. The app attempts to upgrade the database when it is opened after an update.

Back up all three data items regularly and keep the backup somewhere separate from the web server. The Ubuntu guide includes an example backup procedure.

## Project version

The PHP WebApp version is defined in `WebApp/configuration_system.php`; the current release is **v1.3.0** (API version 1.0.1). The PocketBase WebApp has no separate release number; its data contract is the shared schema version stored in `dbInfo` (currently **21**), kept in sync with the database repository via `scripts/sync-pocketbase-schema.sh`.
