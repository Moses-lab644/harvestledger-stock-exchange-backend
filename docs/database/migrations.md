# PostgreSQL Migration Workflow & Ordering Rules
## 1. Local Configuration (No Committed Secrets)
Database migrations read `DATABASE_URL` via `loadDatabaseConfig()` (`src/config/database.ts`). Never commit `.env` or real credentials to Git:
1. Copy the placeholder template locally:
       cp .env.example .env
2. Update `DATABASE_URL` inside your local `.env` (ignored by `.gitignore`) to point to your local PostgreSQL database, or supply it directly in your shell:
       DATABASE_URL="postgresql://harvest_dev:local-password@localhost:5432/harvestledger_dev" npm run db:migrate
## 2. Migration Commands
- **Apply all pending migrations in order:**
      npm run db:migrate
  Creates the `schema_migrations` tracking table if it does not exist, executes each pending `db/migrations/NNNN_*.sql` file inside its own transaction (`BEGIN` ... `COMMIT`), and records its `version` and SHA-256 `checksum`. Re-running `npm run db:migrate` is safe and idempotent—already-applied migrations are skipped.
- **Verify current schema migration state:**
      npm run db:status
  Reports which migrations have already been applied (with timestamps) and which migration files are still pending.
## 3. Migration Ordering & Immutability Rule
1. **Strict Sequential Ordering (`NNNN_description.sql`):** Every SQL migration file in `db/migrations/` must use a unique, zero-padded four-digit prefix (`0001_initial_schema.sql`, `0002_add_indexes.sql`, etc.). The runner sorts migrations lexicographically and applies them strictly in ascending version order so every developer and deployment environment converges on the identical schema.
2. **Never Edit Shared or Applied Migrations:** Once a migration has been committed/shared or applied outside a disposable local database, **never modify or delete that `.sql` file**. Always create a new higher-numbered migration file (e.g., `0002_...sql`) to alter tables, indexes, or constraints. The migration runner verifies a SHA-256 checksum for every applied migration and aborts immediately if an already-applied file has been altered.
