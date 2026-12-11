# Fastify Application Composition Structure
## 1. Module Boundaries & Dependency Flow
HarvestLedger separates HTTP transport, domain workflows, configuration loading, and persistence contracts into single-responsibility modules wired together at a single composition root:
```text
src/server.ts  (Process Startup Entry Point: loads env, validates config, calls app.listen)
      │
      ▼
src/app.ts     (Composition Root: wires AppConfig -> Persistence -> Service -> Fastify Routes)
      │
      ├──► src/config/app-config.ts & src/config/database.ts  (Configuration Loading)
      ├──► src/routes/health.ts & src/routes/v1/exchange.ts   (Route Registration & JSON Schemas)
      │         │
      │         ▼
      │    src/handlers/v1/exchange-handlers.ts               (Thin HTTP Request Handlers)
      │         │
      │         ▼
      ├──► src/services/exchange-service.ts                   (Application Services / Workflows)
      │         │
      │         ▼
      └──► src/persistence/exchange-repository.ts             (PostgreSQL Repository Interfaces)
```
- **Strict Unidirectional Dependencies:** Transport modules (`src/routes/*`, `src/handlers/*`) depend only on `ExchangeApplicationService`. `ExchangeApplicationService` depends only on `ExchangePersistenceBoundary` interfaces (`StockSnapshotRepository`, `WarehouseReceiptRepository`), never on Fastify request/reply objects or raw `pg` clients.
- **Separate Startup vs. Composition Root:** `src/app.ts` (`buildApp`) constructs the Fastify instance without opening a network socket, allowing automated tests to exercise `app.inject()` with custom or fake persistence adapters. `src/server.ts` owns process lifecycle, startup config validation, and `app.listen({ port, host })`.
## 2. Why Transport Code Must Not Own Business Rules or Database Access
1. **Isolated Business Verification:** Keeping business workflows inside `ExchangeApplicationService` lets tests verify idempotency decisions, membership rules, ledger effect deltas, and variance reconciliation directly without constructing HTTP headers, JSON payloads, or Fastify sockets.
2. **Database Boundary Protection:** Preventing route handlers from embedding SQL strings keeps transactional boundaries (`BEGIN ... COMMIT`), PostgreSQL error mapping (`23503`, `23505`, `23514`), and connection pooling centralized behind repository interfaces rather than scattered across HTTP endpoints.
3. **Contract Stability:** Fastify routes and handlers focus exclusively on HTTP status codes, JSON Schema validation, and response serialization, allowing persistence implementations to evolve from `PlaceholderExchangePersistence` to PostgreSQL repositories without changing the `/api/v1` transport layer.
## 3. Future Workflow Ownership
| Upcoming Workflow | Owning Layer & Module |
| :--- | :--- |
| **Stock Snapshot Intake & Stale-Snapshot Policy** | `ExchangeApplicationService.recordStockSnapshot` (`src/services/exchange-service.ts`) coordinating `StockSnapshotRepository` (`src/persistence/exchange-repository.ts`) backed by PostgreSQL `stock_snapshots`. |
| **Transactional Warehouse Receipt, Ledger Effect & Reconciliation Workflow** | `ExchangeApplicationService.recordWarehouseReceipt` (`src/services/exchange-service.ts`) coordinating `WarehouseReceiptRepository` (`src/persistence/exchange-repository.ts`) to persist `warehouse_receipts`, `inventory_ledger_entries`, and `reconciliation_results` atomically. |
| **HTTP Input Validation & Status Mapping** | `src/routes/v1/exchange.ts` and `src/handlers/v1/exchange-handlers.ts` (thin translation between HTTP requests/errors and service commands). |
