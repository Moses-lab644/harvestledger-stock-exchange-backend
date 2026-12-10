# Versioned Health & Discovery API Contract (`/api/v1`)
## 1. Why the `/api/v1` Versioned Prefix Is Used
HarvestLedger scopes its operational and integration endpoints under `/api/v1` to establish an explicit, durable contract boundary:
- **Safe Contract Evolution:** Upstream supplier ERPs and warehouse dock systems integrate against fixed request/response schemas. Versioning under `/api/v1` allows HarvestLedger to introduce breaking field or workflow changes in a future `/api/v2` namespace without disrupting active v1 integrations.
- **Separation from Infrastructure Liveness:** Unversioned `GET /health` remains a minimal process-level probe for container orchestrators, whereas `GET /api/v1/health` and `GET /api/v1` expose structured, versioned contract metadata (`apiVersion: "v1"`, correlation IDs, and explicit readiness semantics).
---
## 2. Liveness vs. Readiness Semantics
HarvestLedger explicitly distinguishes **liveness** from **readiness** so operators, load balancers, and upstream partners never mistake a running Node.js event loop for a verified PostgreSQL connection:
| Concept | Question Answered | Endpoint & Field | Current Behaviour |
| :--- | :--- | :--- | :--- |
| **Liveness** | Is the Fastify HTTP process alive and able to handle incoming requests? | `GET /health` & `GET /api/v1/health` (`liveness.status: "alive"`) | Returns `HTTP 200` whenever the Fastify HTTP server is running. |
| **Readiness** | Can the service safely handle all declared dependencies, including PostgreSQL? | `GET /api/v1/health` (`readiness`) | Reports `status: "http_ready_only"`, `httpReady: true`, and **`databaseChecked: false`** because no live PostgreSQL readiness probe is wired yet. |
### Honest Readiness Limitation
At this stage of the service, `GET /api/v1/health` **does not** execute `SELECT 1` or verify PostgreSQL connectivity. Rather than fabricating `databaseReady: true`, the contract explicitly returns `databaseChecked: false` alongside a human-readable `reason` explaining that only HTTP request handling is verified.
---
## 3. Endpoints, Schemas & Status Codes
### 3.1 `GET /api/v1/health`
- **Request Headers (`v1CorrelationHeadersSchema`):** Optional `x-request-id` (`1..128` non-whitespace characters, pattern `^\S+$`—no leading, trailing, or internal spaces such as `trace 42`). When omitted, Fastify generates a UUID v4 correlation identifier.
- **`200 OK` Response (`v1HealthResponseSchema`):**
  ```json
  {
    "status": "ok",
    "service": "harvestledger-exchange-api",
    "apiVersion": "v1",
    "requestId": "req-ops-20261210-001",
    "liveness": { "status": "alive" },
    "readiness": {
      "status": "http_ready_only",
      "httpReady": true,
      "databaseChecked": false,
      "reason": "PostgreSQL readiness probe is not implemented yet; process is ready for HTTP contract requests only."
    },
    "timestamp": "2026-12-10T09:30:00.000Z"
  }
  ```
- **`400 Bad Request` Response (`errorResponseSchema`):** Returned when `x-request-id` fails header schema validation (for example, blank/whitespace-only or longer than 128 characters).
- **`500 Internal Server Error` Response (`errorResponseSchema`):** Returned with `{ "error": { "code": "INTERNAL_SERVER_ERROR", "message": "Internal Server Error" } }` for any non-`400` runtime failure (normalizing internal error status codes so all responses stay strictly within the declared `200`/`400`/`500` contract).
### 3.2 `GET /api/v1`
- **`200 OK` Response (`v1DiscoveryResponseSchema`):** Returns `service`, `apiVersion: "v1"`, `requestId`, and canonical `/api/v1` endpoint paths (`health`, `stockSnapshots`, `warehouseReceipts`).
- **`400` / `500` Error Responses (`errorResponseSchema`):** Uses the same structured error envelope as `/api/v1/health`.
---
## 4. Request Correlation & Structured Diagnostics
1. **Response Header (`200`, `400`, `500`, and `404`):** The `onSend` hook in `src/app.ts` attaches the `x-request-id` header to **every** HTTP response—including `400 VALIDATION_ERROR`, `500 INTERNAL_SERVER_ERROR`, and `404 not_found` responses.
2. **JSON Body (`200` Responses Only):** `200 OK` responses on `/api/v1/health` and `/api/v1` also echo `requestId` in the JSON body; `400`, `500`, and `404` JSON error bodies carry only the `{ "error": ... }` object (`{ "error": "not_found", "message": "Route not found" }` for `404`), so clients correlate failures via the `x-request-id` response header.
3. **Structured Server Logs:** `onResponse` and `setNotFoundHandler` hooks in `src/app.ts` emit structured JSON log entries containing `requestId`, `method`, `url`, and `statusCode`, allowing operators to correlate any client-visible `x-request-id` header directly to server diagnostics.
2. **Structured Server Logs:** `onResponse` and `setNotFoundHandler` hooks in `src/app.ts` emit structured JSON log entries containing `requestId`, `method`, `url`, and `statusCode`, allowing operators to correlate any client-visible failure directly to server logs.



---
## 5. Readiness Status-Code Policy (`503 Service Unavailable` vs. `200 OK` Degraded Body)
### Chosen Policy
- **`200 OK` (`status: "ok"`):** Returned only when the process is alive and its `PersistenceReadinessProbe` (`src/persistence/readiness.ts`) does not report an unreachable dependency (`UnconfiguredPersistenceReadinessProbe` honestly reports `databaseChecked: false` until PostgreSQL pool checks exist).
- **`503 Service Unavailable` (`status: "not_ready"`):** Returned whenever `PersistenceReadinessProbe.checkReachable()` reports `reachable: false`. The payload explicitly keeps `liveness.status: "alive"` while setting `readiness.status: "not_ready"`, `databaseChecked: true`, and a safe public reason (`"Persistence dependency is currently unreachable"`), accompanied by `x-request-id` correlation and structured operator diagnostics.
### Why `503 Service Unavailable` Beats Returning `200 OK` with a Degraded JSON Body
1. **Standard Load-Balancer & Reverse-Proxy Routing:** Infrastructure load balancers, Kubernetes readiness probes, and API gateways determine traffic eligibility from the HTTP status code (`2xx` = route traffic, `503` = drain/stop routing) without parsing custom JSON fields. Returning `200 OK` with `{ "status": "degraded" }` causes standard HTTP health checks to keep routing write traffic (`POST /api/v1/stock-snapshots`, `POST /api/v1/warehouse-receipts`) to an instance whose database dependency is down.
2. **Clean Liveness vs. Readiness Separation:** Because `GET /health` and `liveness.status` continue reporting `"alive"` during a `503` readiness failure, orchestrators know **not** to kill and restart the Node.js process during a transient PostgreSQL outage, while traffic routers immediately pause incoming API traffic until `GET /api/v1/health` recovers to `200 OK`.
3. **Predictable Operational Alerting:** HTTP-level monitoring and upstream partner integrations can distinguish healthy (`200`), bad client request (`400`), unexpected server defect (`500`), and dependency unavailability (`503`) uniformly without bespoke payload inspection.
### Vitest Verification Evidence Supporting This Decision
- **Test File & Case:** `tests/persistence-readiness-recovery.test.ts` — `Persistence Readiness Boundary, Failure Diagnosis & Recovery > distinguishes alive-but-not-ready (503) during persistence outage and recovers to 200 without route code changes` (alongside `tests/v1-health-contract.test.ts`).
- **Assertions Proving the Contract:**
  1. **Initial Healthy Baseline (`200 OK`):** Asserts `GET /api/v1/health` returns `HTTP 200`, `status: "ok"`, `liveness.status: "alive"`, and `readiness: { status: "http_ready_only", httpReady: true, databaseChecked: false }`.
  2. **Injected Persistence Failure (`503 Service Unavailable`):** Triggers `SimulatedPersistenceReadinessProbe.setUnreachable(...)` via `buildApp({ readinessProbe })` and asserts `GET /api/v1/health` returns `HTTP 503` with `status: "not_ready"`, `liveness.status: "alive"`, `readiness: { status: "not_ready", httpReady: true, databaseChecked: true, reason: "Persistence dependency is currently unreachable" }`, matching `x-request-id` header (`corr-ready-down-503`), and redacted `diagnosticDetail` in the structured log record without leaking credentials.
  3. **Dependency Recovery (`200 OK`):** Restores `probe.setReachable()` on the same app instance without modifying route code and asserts `GET /api/v1/health` returns `HTTP 200` (`status: "ok"`, `requestId: "corr-ready-recovered-200"`).
### Recorded Full Suite & Local Startup Verification (`2026-12-10`)
- **Vitest Suite (`npm test`):**
  ```text
  Test Files  18 passed | 1 skipped (19)
       Tests  71 passed | 7 skipped (78)
  ✓ tests/persistence-readiness-recovery.test.ts (1 test)
  ✓ tests/v1-health-contract.test.ts (5 tests)
  ✓ tests/centralized-error-handling.test.ts (4 tests)
  ✓ tests/composition-structure.test.ts (4 tests)
  ```
- **Local Development Startup (`docs/local-setup.md`):**
  ```text
  PORT=3000 HOST=127.0.0.1 DATABASE_URL=postgresql://harvest_dev:<local-only>@localhost:5432/harvestledger_dev npm run dev
  {"level":30,"environment":"development","port":3000,"databaseConfig":"valid","msg":"Startup configuration validated"}
  {"level":30,"msg":"Server listening at http://127.0.0.1:3000"}
  curl -i http://localhost:3000/api/v1/health
  HTTP/1.1 200 OK
  {"status":"ok","service":"harvestledger-exchange-api","apiVersion":"v1","requestId":"59e2a5c2-a5e6-4d19-8a81-35b0f2c82689","liveness":{"status":"alive"},"readiness":{"status":"http_ready_only","httpReady":true,"databaseChecked":false,"reason":"PostgreSQL readiness probe is not implemented yet; process is ready for HTTP contract requests only."},"timestamp":"2026-12-10T14:57:51.629Z"}
  ```
---
## 6. Live PostgreSQL Connectivity & TLS Verification (`Sprint Month 3-2`)
- **Automated Verification (`tests/postgres-connectivity.test.ts` — 5/5 passing; full suite `19 passed | 1 skipped (20)`, `76 passed | 7 skipped (83)`):**
  - Verifies typed `loadPostgresConnectionConfig()` (`host`, `port`, `database`, `user`, `password`, `sslMode`), mandatory password validation (`ConfigError` without echoing secrets), default `verify-full` TLS (`rejectUnauthorized: true`) on non-local hosts, rejection of untrusted self-signed certificates (`503 not_ready`), pool closure on `app.close()`, and `503` correlated diagnostic logging when PostgreSQL is unreachable.
- **Live Local PostgreSQL Evidence:** Recorded in `docs/local-setup.md` (`GET /api/v1/health` -> `HTTP 200 OK` with `readiness.status: "ready"`, `databaseChecked: true` when connected, and `HTTP 503 Service Unavailable` with `x-request-id` matching `diagnosticDetail: "connect ECONNREFUSED 127.0.0.1:1"` when unreachable).
