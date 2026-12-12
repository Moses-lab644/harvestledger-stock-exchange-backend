# Versioned Health & Discovery API Contract (`/api/v1`)
## 1. Why the `/api/v1` Versioned Prefix Is Used
HarvestLedger scopes its operational and integration endpoints under `/api/v1` to establish an explicit, durable contract boundary:
- **Safe Contract Evolution:** Upstream supplier ERPs and warehouse dock systems integrate against fixed request/response schemas. Versioning under `/api/v1` allows HarvestLedger to introduce breaking field or workflow changes in a future `/api/v2` namespace without disrupting active v1 integrations.
- **Separation from Infrastructure Liveness:** Unversioned `GET /health` remains a minimal process-level probe for container orchestrators, whereas `GET /api/v1/health` and `GET /api/v1` expose structured, versioned contract metadata (`apiVersion: "v1"`, correlation IDs, and explicit readiness semantics).
---
## 2. Liveness vs. Readiness Semantics
HarvestLedger explicitly distinguishes **liveness** from **readiness** across all three runtime states so operators, load balancers, and upstream partners can distinguish a verified PostgreSQL connection, an unconfigured test harness, and an unreachable database:
| State / Concept | Question Answered | HTTP Status & Top-Level `status` | `liveness` & `readiness` Contract |
| :--- | :--- | :--- | :--- |
| **Liveness (`GET /health` & `GET /api/v1/health`)** | Is the Fastify HTTP process alive and able to handle incoming requests? | `200` on `/health`; `liveness.status: "alive"` on `/api/v1/health` | Remains `"alive"` whenever the Fastify HTTP server is running--even when PostgreSQL is unreachable (`503` readiness). |
| **1. Ready (PostgreSQL Verified)** | Can the service reach its configured PostgreSQL dependency (`SELECT 1 AS ok`)? | `200 OK` (`status: "ok"`) | `readiness: { status: "ready", httpReady: true, databaseChecked: true, reason: "PostgreSQL connectivity verified" }` |
| **2. Unconfigured Database (Isolated HTTP Harness)** | Is the HTTP layer running without database settings (e.g., isolated unit tests)? | `200 OK` (`status: "ok"`) | `readiness: { status: "http_ready_only", httpReady: true, databaseChecked: false, reason: "PostgreSQL readiness probe is not implemented yet; process is ready for HTTP contract requests only." }` |
| **3. Not Ready (PostgreSQL Unreachable / Failed Check)** | Is the process alive while its PostgreSQL dependency is unreachable or failing TLS/query checks? | `503 Service Unavailable` (`status: "not_ready"`) | `liveness: { status: "alive" }`, `readiness: { status: "not_ready", httpReady: true, databaseChecked: true, reason: "Persistence dependency is currently unreachable" }` |
---
## 3. Endpoints, Schemas & Status Codes
### 3.1 `GET /api/v1/health`
- **Request Headers (`v1CorrelationHeadersSchema`):** Optional `x-request-id` (`1..128` non-whitespace characters, pattern `^\S+$`). When omitted, Fastify generates a UUID v4 correlation identifier.
- **`200 OK` Response -- PostgreSQL Reachable (`v1HealthResponseSchema`):**
  ```json
  {
    "status": "ok",
    "service": "harvestledger-exchange-api",
    "apiVersion": "v1",
    "requestId": "corr-live-pg-ready-200",
    "liveness": { "status": "alive" },
    "readiness": {
      "status": "ready",
      "httpReady": true,
      "databaseChecked": true,
      "reason": "PostgreSQL connectivity verified"
    },
    "timestamp": "2026-12-10T20:45:00.000Z"
  }
  ```
- **`200 OK` Response -- Unconfigured Database Harness (`v1HealthResponseSchema`):** Returns `"status": "http_ready_only"` and `"databaseChecked": false` when `buildApp()` has no database settings or injected pool.
- **`503 Service Unavailable` Response -- PostgreSQL Unreachable (`v1HealthNotReadyResponseSchema`):**
  ```json
  {
    "status": "not_ready",
    "service": "harvestledger-exchange-api",
    "apiVersion": "v1",
    "requestId": "corr-live-pg-fail-503",
    "liveness": { "status": "alive" },
    "readiness": {
      "status": "not_ready",
      "httpReady": true,
      "databaseChecked": true,
      "reason": "Persistence dependency is currently unreachable"
    },
    "timestamp": "2026-12-10T20:45:10.000Z"
  }
  ```
- **`400 Bad Request` / `500 Internal Server Error` (`errorResponseSchema`):** Returned when `x-request-id` fails header validation (`400 VALIDATION_ERROR`) or an unexpected runtime defect occurs (`500 INTERNAL_SERVER_ERROR`).
### 3.2 `GET /api/v1`
- **`200 OK` Response (`v1DiscoveryResponseSchema`):** Returns `service`, `apiVersion: "v1"`, `requestId`, and canonical `/api/v1` endpoint paths (`health`, `stockSnapshots`, `warehouseReceipts`).
- **`400` / `500` Error Responses (`errorResponseSchema`):** Uses the same structured error envelope as `/api/v1/health`.
---
## 4. Request Correlation & Structured Diagnostics
1. **Response Header (`200`, `503`, `400`, `500`, and `404`):** The `onSend` hook in `src/app.ts` attaches the `x-request-id` header to **every** HTTP response.
2. **JSON Body (`200` and `503` Health/Discovery Responses):** Both `200 OK` and `503 Service Unavailable` responses on `/api/v1/health` echo `requestId` in the JSON body; `400`, `500`, and `404` error bodies carry `{ "error": ... }` while clients correlate via the `x-request-id` response header.
3. **Structured Server Logs:** `onResponse`, `setNotFoundHandler`, and `v1StatusRoutes` emit structured JSON log entries containing `requestId`, `method`, `route`, `statusCode`, and sanitized `diagnosticDetail` (with credentials redacted via `sanitizeDiagnosticText()`).
---
## 5. Readiness Status-Code Policy (`503 Service Unavailable` vs. `200 OK` Degraded Body)
### Chosen Policy
- **`200 OK` (`status: "ok"`):** Returned only when the process is alive and `PersistenceReadinessProbe.checkReachable()` (`src/persistence/readiness.ts`) reports `reachable: true` (`status: "ready"`, `databaseChecked: true` when backed by PostgreSQL `SELECT 1 AS ok`, or `status: "http_ready_only"`, `databaseChecked: false` when unconfigured).
- **`503 Service Unavailable` (`status: "not_ready"`):** Returned whenever `PersistenceReadinessProbe.checkReachable()` reports `reachable: false`. The payload explicitly keeps `liveness.status: "alive"` while setting `readiness.status: "not_ready"`, `databaseChecked: true`, and a safe public reason (`"Persistence dependency is currently unreachable"`), accompanied by `x-request-id` correlation and sanitized structured diagnostics.
### Why `503 Service Unavailable` Beats Returning `200 OK` with a Degraded JSON Body
1. **Standard Load-Balancer & Reverse-Proxy Routing:** Load balancers, Kubernetes readiness probes, and API gateways determine traffic eligibility from the HTTP status code (`2xx` = route traffic, `503` = drain/stop routing) without parsing custom JSON fields. Returning `200 OK` with `{ "status": "degraded" }` would keep routing write traffic to an instance whose database dependency is down.
2. **Clean Liveness vs. Readiness Separation:** Because `GET /health` and `liveness.status` continue reporting `"alive"` during a `503` readiness failure, orchestrators do **not** kill and restart a healthy Node.js process during a transient PostgreSQL outage, while traffic routers immediately pause incoming API traffic until `GET /api/v1/health` recovers to `200 OK`.
3. **Predictable Operational Alerting:** HTTP-level monitoring and upstream partner integrations can distinguish healthy (`200`), bad client request (`400`), unexpected server defect (`500`), and dependency unavailability (`503`) uniformly without bespoke payload inspection.
### Automated & Live Verification Evidence (`tests/postgres-connectivity.test.ts` & `tests/persistence-readiness-recovery.test.ts`)
- **`tests/postgres-connectivity.test.ts` (5/5 passing):** Verifies `loadPostgresConnectionConfig()` (`host`, `port`, `database`, `user`, `password`, `sslMode`), mandatory password validation (`ConfigError` without echoing secrets), default `verify-full` TLS (`rejectUnauthorized: true`) on non-local hosts, rejection of untrusted self-signed certificates (`503 not_ready`), pool closure on `app.close()`, and `503` correlated diagnostic logging when PostgreSQL is unreachable.
- **`tests/persistence-readiness-recovery.test.ts` (1/1 passing):** Verifies initial `200` healthy baseline, `503` not-ready failure diagnostics, and automatic `200` recovery without route code changes.
- **Live Local PostgreSQL Walkthrough:** Recorded in `docs/local-setup.md` (`GET /api/v1/health` -> `HTTP 200 OK` with `readiness.status: "ready"`, `databaseChecked: true` when connected, and `HTTP 503 Service Unavailable` with matching `x-request-id` log when unreachable).
