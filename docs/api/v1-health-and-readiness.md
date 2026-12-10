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
- **Request Headers (`v1CorrelationHeadersSchema`):** Optional `x-request-id` (`1..128` non-whitespace characters, pattern `^\S(.*\S)?$`). When omitted, Fastify generates a UUID v4 correlation identifier.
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
1. **Header Propagation:** Every HTTP response includes the `x-request-id` header matching `requestId` in the JSON payload.
2. **Structured Server Logs:** `onResponse` and `setNotFoundHandler` hooks in `src/app.ts` emit structured JSON log entries containing `requestId`, `method`, `url`, and `statusCode`, allowing operators to correlate any client-visible failure directly to server logs.
2. **Structured Server Logs:** `onResponse` and `setNotFoundHandler` hooks in `src/app.ts` emit structured JSON log entries containing `requestId`, `method`, `url`, and `statusCode`, allowing operators to correlate any client-visible failure directly to server logs.

