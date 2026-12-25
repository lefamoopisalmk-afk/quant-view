# Hosted accounts

Quant View's normal desktop mode is still local and does not use accounts. A hosted deployment can enable password-only accounts and store each account's chart state, alerts, alert history, custom indicators, and imported CSV files in PostgreSQL.

Do not expose a local-mode server to the internet. For a public service with private cloud saves, deploy behind HTTPS and set `QT_AUTH=1` with PostgreSQL as described below.

For a no-account public preview, set `QT_PUBLIC_GUEST=1` and `QT_PUBLIC_ORIGIN` to the site's HTTPS origin. On Render, `RENDER_EXTERNAL_URL` supplies the origin automatically. This mode needs no database: each visitor's chart state stays in that visitor's browser. The server only allows read-only requests plus chart analysis requests, and does not store visitor state, alerts, imports, or custom indicators. Only indicator files explicitly listed in `PUBLIC_CUSTOM_FILES` are shared. Do not enable both `QT_AUTH` and `QT_PUBLIC_GUEST`.

## Requirements

- Node.js 18 or newer.
- PostgreSQL 14 or newer.
- A public hostname with HTTPS.
- A reverse proxy that preserves the original `Host` header and forwards requests only to the Quant View server.

Hosted mode uses the `pg` package. Install production dependencies in the hosting environment with `npm install --omit=dev`. No local database is needed; DBeaver can connect to a hosted PostgreSQL service if desired.

## Configuration

Set these variables in the host's secret/environment settings, not in source control:

| Variable | Required | Example |
|---|---:|---|
| `QT_AUTH` | Yes | `1` |
| `QT_PUBLIC_ORIGIN` | Yes | `https://charts.example.com` |
| `DATABASE_URL` | Yes | A PostgreSQL connection string from the database host |
| `HOST` | No | `0.0.0.0` (the default with accounts enabled) |
| `PORT` | No | `3777` |
| `NODE_ENV` | Yes for a public service | `production` |
| `QT_DATABASE_SSL` | No | `1` (default; verifies the database TLS certificate). Set to `0` only for a trusted local test database. |
| `QT_COOKIE_SECURE` | No | `1` (default; keep enabled for HTTPS) |

Example for a hosting platform that supplies environment variables:

```text
QT_AUTH=1
QT_PUBLIC_ORIGIN=https://charts.example.com
DATABASE_URL=<provided by the PostgreSQL service>
NODE_ENV=production
```

Start with `node server.js`. The first run creates the `qt_users`, `qt_sessions`, and `qt_user_data` tables. Schema changes are applied with safe `CREATE TABLE IF NOT EXISTS` statements.

In production, startup refuses an HTTP public origin. The application also checks the configured host and the browser's `Origin` on writes. Keep the Node port private behind the HTTPS proxy; do not expose it directly.

## Account and data behavior

- People create accounts with a normalized, unique full name and a password of at least 12 characters. Passwords are stored as salted scrypt hashes.
- Sessions use random bearer tokens stored only as SHA-256 hashes in PostgreSQL and are sent in `HttpOnly`, `SameSite=Strict`, `Secure` cookies.
- There is no email address, password reset, or automatic account recovery. Back up the database securely.
- Each user's state, alerts, alert history, custom indicator source, and imported data are stored under that user's database ID. They are never loaded from another account.
- Existing local files in `data/` and `custom/` are not copied into new hosted accounts; they stay on that computer.
- Uploaded CSVs are limited to 20 MB each and 100 MB total per account. Custom indicators are limited to 1 MB each and 10 MB total per account.
- In hosted mode, custom JavaScript is syntax-checked and run only in that user's browser. It is not executed by the server.
- Server-side alerts support built-in indicators. Hosted alert webhooks are limited to HTTPS Discord, Slack, and Telegram hosts.
- The hosted chart API locks chart candles, symbol lookup and saved watchlists to `FX:XAUUSD`. It uses OANDA spot gold when an OANDA feed is configured, otherwise BiQuote's public XAU/USD spot candles from ScoreCM. That feed is not FXCM, so small broker quote differences can remain.
- The PTQ connector and local shutdown endpoint are disabled when accounts are enabled.

Anyone who can reach the public site can register an account. There is no administrator approval or account deletion screen yet. Restrict registration at the reverse proxy if the service should be invitation-only, and maintain database backups and a deletion process before accepting real users.

## Before launch

This account mode is a deployment foundation, not a hosted service by itself. Choose a hosting provider, configure and test HTTPS, set database backups, review data-retention requirements, and run the complete test suite before sharing a public URL. Never commit `DATABASE_URL` or database credentials.
