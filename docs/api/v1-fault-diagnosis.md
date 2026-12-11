# Contract Fault Diagnosis & Regression Record (`/api/v1`)
## 1. Fault Diagnosed During HTTP Boundary Verification
- **Symptom Observed:** During initial Fastify integration setup, two contract mismatches were caught before locking the `/api/v1` HTTP boundary:
  1. **Unversioned Route Exposure / Missing `/api/v1` Prefix:** Registering `app.post('/stock-snapshots', ...)` directly on the root Fastify instance made `/stock-snapshots` respond with `201 Created` while `/api/v1/stock-snapshots` returned `404 Not Found`.
  2. **Zero-Quantity Receipt Acceptance (`receivedQuantity: 0`):** Using `minimum: 0` instead of `minimum: 1` on `createWarehouseReceiptBodySchema.properties.receivedQuantity` allowed `POST /api/v1/warehouse-receipts` with `receivedQuantity: 0` to pass schema validation (`201 Created`) instead of failing at the HTTP boundary (`400 Bad Request`).
## 2. Root Cause
1. **Prefix Omission:** `v1ExchangeRoutes` was registered without `{ prefix: API_V1_PREFIX }` (`'/api/v1'`), bypassing the agreed versioning convention and exposing an unversioned path that could conflict with future `/api/v2` isolation.
2. **Overly Permissive Schema Bound:** `receivedQuantity` reused the non-negative (`minimum: 0`) rule from `reportedQuantity` rather than enforcing the warehouse receipt contract invariant that a physical intake receipt must represent a positive integer (`minimum: 1`).
## 3. Correction Applied
1. Registered `v1ExchangeRoutes` in `src/app.ts` strictly under `{ prefix: API_V1_PREFIX }` (`'/api/v1'`), ensuring `/api/v1/stock-snapshots` and `/api/v1/warehouse-receipts` are reachable while unversioned paths (`/stock-snapshots`) and unimplemented future version paths (`/api/v2/stock-snapshots`) return `404 Not Found`.
2. Updated `createWarehouseReceiptBodySchema` and `warehouseReceiptResponseSchema` in `src/contracts/v1/schemas.ts` to enforce `type: 'integer'` and `minimum: 1` on `receivedQuantity`.
## 4. Regression Tests Added
`tests/v1-http-boundary.test.ts` retains explicit regression assertions preventing either fault from returning:
- Verifies `POST /stock-snapshots` (without `/api/v1`) returns `404 Not Found` while `POST /api/v1/stock-snapshots` returns `201 Created`.
- Verifies `POST /api/v1/warehouse-receipts` with `receivedQuantity: 0` (or negative/fractional values) returns `400 Bad Request` (`VALIDATION_ERROR`).
- Verifies `/api/v1` remains reachable with its documented contract shape (`persisted: false`, `persistenceMode: 'CONTRACT_PLACEHOLDER'`) while future `/api/v2/...` paths remain reserved (`404 Not Found`).
