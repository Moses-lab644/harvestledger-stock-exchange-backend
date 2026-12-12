# Snapshot API module (`/api/v1`)

## Namespace
All versioned endpoints live under `/api/v1`. The prefix is defined once as `API_V1_PREFIX` in
`src/contracts/v1/schemas.ts` and applied where the route modules are registered in `src/app.ts`.
Unprefixed routes such as `/stock-snapshots` return the standard JSON 404.

## Layering
| Layer | File | Responsibility |
|---|---|---|
| Contract | `src/contracts/v1/schemas.ts` | JSON Schemas for request and response bodies |
| Route | `src/routes/v1/exchange.ts` | Declares `POST /stock-snapshots` and `POST /warehouse-receipts`, attaches schemas |
| Handler | `src/handlers/v1/exchange-handlers.ts` | Thin HTTP adapter: reads the request, calls the service, maps the result to a status |
| Service | `src/services/exchange-service.ts` | Application decisions, independent of HTTP |
| Persistence | `src/persistence/exchange-repository.ts` | Database access behind an interface, replaceable in tests |

Each layer can be tested on its own: schemas by HTTP injection, the service with a fake persistence
boundary, and the repository against a disposable test database.

## Current behaviour
`POST /api/v1/stock-snapshots` validates its input and returns a placeholder response. Production
stock processing is not part of this milestone; see `docs/api/v1-integration-contract.md` for the
request and response fields.

## Repository hygiene
The root `.gitignore` is committed and ignores dependencies, build output, environment files
(keeping `.env.example`, `.env.sample` and `.env.template`), coverage, logs and editor files.
`tests/repo-hygiene.test.ts` checks the rules, that the example exceptions come after the
patterns they except, that `.env.example` holds no connection string, and that `.gitignore` is tracked.
`.env.example` lists variable names only, such as `DATABASE_URL`, never real values.
## Run and test
Full steps are in [docs/local-setup.md](../local-setup.md). In short:
```bash
cp .env.example .env     # then set DATABASE_URL (name only here; use your own local value)
npm install
npm run dev              # starts the API; GET /api/v1/health shows readiness
npm test                 # database tests are skipped unless DATABASE_URL and TEST_DB_RESET are set
```
Settings used: `DATABASE_URL` (required), `PORT`, `HOST`, `PGSSLMODE`, `NODE_ENV`.