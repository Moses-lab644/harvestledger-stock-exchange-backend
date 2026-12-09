# Local setup

## Prerequisites
- Node.js 20.12 or newer (`node -v`)
- npm (bundled with Node)
- PostgreSQL 14 or newer, installed locally

## 1. Create the local database
Using `psql` as a PostgreSQL superuser:

```sql
CREATE USER harvest_dev WITH PASSWORD 'change-me-local-only';
CREATE DATABASE harvestledger_dev OWNER harvest_dev;
```

These are synthetic local credentials. Never reuse real or production secrets.

## 2. Configure the environment
```bash
cp .env.example .env        # PowerShell: Copy-Item .env.example .env
```
Edit `.env` if your local PostgreSQL uses a different user, password or port.
`.env` is git-ignored; only `.env.example` is committed.

| Variable | Required | Notes |
|---|---|---|
| `PORT` | no | HTTP port, default 3000 |
| `HOST` | no | Bind address |
| `DATABASE_URL` | yes | `postgresql://USER:PASSWORD@HOST:PORT/DATABASE` |

If `DATABASE_URL` is missing or malformed, the config loader
(`src/config/database.ts`) throws a clear `ConfigError`. It does not connect
to the database; startup code decides when to do that.

## 3. Install and run
```bash
npm install
npm run dev      # watch mode
npm run build    # compile TypeScript to dist/
npm start        # run the compiled build
npm test         # run the Vitest suite
npm run coverage   # run tests with a coverage report (written to coverage/)
```

## Troubleshooting
- **"Missing required setting DATABASE_URL"**: `.env` is missing or incomplete; repeat step 2.
- **Vitest "Cannot find native binding"**: delete `node_modules` and `package-lock.json`, run `npm install`
  again, and check that `node -v` is 20.12 or newer.
- **PowerShell**: `rm -rf` does not work; use `Remove-Item -Recurse -Force node_modules`.
## 4. Database Migrations
See [PostgreSQL Migration Workflow, Recovery & Ordering Rules](docs/database/migrations.md) for 
pm run db:migrate, 
pm run db:status, and restricted local database reset instructions.
