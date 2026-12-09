# Troubleshooting: service will not start (missing database setting)

Recorded 2026-12-09. Startup validates configuration **before** the server listens and
reports the outcome as a structured record with named fields.

## Symptom
Running `npx tsx src/server.ts` (or `npm run dev`) with no `.env` exits immediately with code 1. Nothing listens, and stderr shows one record:

    {"level":50,"time":1796818267170,"msg":"Startup aborted: invalid configuration","environment":"development","port":3000,"databaseConfig":"invalid","setting":"DATABASE_URL","reason":"Missing required setting DATABASE_URL. Copy .env.example to .env and set it (see docs/local-setup.md)."}

## Smallest useful diagnostic detail
The `setting` field names the problem setting (`DATABASE_URL`) and `databaseConfig` is `invalid`.
`environment` and `port` show what the service was preparing to use.

## Root cause
The `.env` file was missing, so `DATABASE_URL` was not set. The configuration loader
(`src/config/database.ts`) rejected it before the server began listening.

## Correction
Copy the template and edit it: `Copy-Item .env.example .env` (PowerShell) or
`cp .env.example .env`. Then run `npm run dev`.

## Proof the service is runnable again
With `.env` restored, startup emits a success record and `GET /health` returns HTTP 200:

    {"level":30,"time":1796818282120,"environment":"development","port":3000,"databaseConfig":"valid","msg":"Startup configuration validated"}

## Safe logging rules
Records carry only the environment name, effective port, validation result and the name
of the offending setting. They never include the database URL, the password, or the
contents of `.env`.

## Why validation happens before the application accepts requests
- Fail fast: a misconfigured service stops at once with one clear cause, instead of
  starting and failing later with a harder-to-trace error.
- No half-working service: without startup validation, `/health` could answer "ok"
  while every database request would fail.
- Clear signal: the non-zero exit code lets scripts, process managers and CI see that
  the start failed.