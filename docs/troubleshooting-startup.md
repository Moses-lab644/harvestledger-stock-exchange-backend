# Troubleshooting: service will not start (missing database setting)
Recorded 2026-12-09.
## Symptom
Running `npx tsx src/server.ts` exits immediately with code 1 and the server never listens:
    Startup aborted: Missing required setting DATABASE_URL. Copy .env.example to .env and set it (see docs/local-setup.md).
## Smallest useful diagnostic detail
The message names the exact setting: `DATABASE_URL`. No other log reading is needed.
## Root cause
The `.env` file was missing, so `DATABASE_URL` was not set. The configuration loader
(`src/config/database.ts`) rejected it at startup, before the server began listening.
## Correction
Copy the template and edit it: `Copy-Item .env.example .env` (PowerShell) or
`cp .env.example .env`. Then run `npm run dev`.
## Proof the service is runnable again
After restoring `.env`, `npm run dev` logs "Database configuration OK" followed by
"Server listening at http://127.0.0.1:3000", and `GET /health` returns HTTP 200 with
`{"status":"ok","service":"harvestledger-exchange-api"}`.
## Why validation happens before the application accepts requests
- Fail fast: a misconfigured service stops at once with one clear cause, instead of
  starting and failing later with a harder-to-trace error.
- No half-working service: without startup validation, `/health` could answer "ok"
  while every database request would fail.
- Clear signal: the non-zero exit code lets scripts, process managers and CI see that
  the start failed.
- Safe diagnostics: the message names the setting but never prints the URL or password.