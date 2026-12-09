# Architecture Decision & Defense: Duplicate-Receipt Protection Design
## 1. Problem Statement & Operational Failure Mode
Warehouse loading docks frequently operate over intermittent mobile or rural connectivity. When a dock scanner or warehouse management system (WMS) submits a physical receipt (`POST /api/v1/warehouse-receipts`), two failure modes occur in production:
1. **Concurrent Race Conditions:** Two worker threads or retry timers transmit the same receipt within milliseconds of each other before the first request finishes committing.
2. **Delayed Replay / Batch Re-Delivery:** A client times out waiting for HTTP `201 Created` (or a batch job re-exports yesterday's intake file) and submits the exact same receipt again under the same `Idempotency-Key` or a new `Idempotency-Key` carrying the same `(warehouseId, sourceMessageId)`.
If duplicate protection fails, HarvestLedger records **two warehouse receipts for one physical delivery**, doubling `received_quantity` (e.g., recording `420` crates instead of `210` crates against a `240`-crate snapshot) and emitting a false `+180` crate overage reconciliation.
---
## 2. Comparison of Candidate Approaches
| Design Option | Mechanism | Failure Mode Prevented / Exposed | Operational Verdict |
| :--- | :--- | :--- | :--- |
| **Option A: Application-Only Check (`SELECT` then `INSERT`)** | Service queries `SELECT 1 FROM warehouse_receipts WHERE warehouse_id = $1 AND source_message_id = $2` before inserting. | **Fails under concurrency (TOCTOU Race):** Two simultaneous requests both execute `SELECT`, both observe zero rows before either commits, and both proceed to `INSERT` duplicate receipts. | **Rejected** — Unsafe under concurrent load; cannot prevent race conditions without database-level mutual exclusion. |
| **Option B: Silent Database Ignore (`ON CONFLICT DO NOTHING` without response tracking)** | Database unique constraint blocks the second row, and the API returns a generic `200 OK` without checking payload equivalence. | **Masks conflicting data:** If a buggy client reuses `sourceMessageId` or `Idempotency-Key` with a *different* `receivedQuantity` (`210` vs. `190`), silently returning `200 OK` tricks the sender into believing the altered quantity was accepted. | **Rejected** — Violates explicit contract feedback and hides silent data corruption. |
| **Option C: Database Unique Constraints + Explicit Idempotency & Conflict Responses (Chosen)** | Enforces `PRIMARY KEY (idempotency_key)` on `idempotency_records` and `UNIQUE (warehouse_id, source_message_id)` on `warehouse_receipts` inside a single PostgreSQL transaction, paired with canonical payload fingerprinting. | **Prevents both concurrent races and silent payload drift:** Concurrent transactions serialize on the database unique index; identical retries deterministically replay the stored response (`200 OK`), while altered payloads fail loudly (`409 Conflict`). | **Accepted** — Guarantees single-receipt persistence under concurrency and deterministic client responses. |
---
## 3. Why Application-Only Lookups Race Under Concurrency
In a read-then-write application check without a unique database constraint:
    Time   Worker A (Request 1: 210 crates)         Worker B (Concurrent Retry: 210 crates)
    ----   ----------------------------------       ---------------------------------------
    t1     BEGIN                                    BEGIN
    t2     SELECT ... WHERE source_message_id='M1'  (0 rows visible)
    t3                                              SELECT ... WHERE source_message_id='M1'  (0 rows visible)
    t4     INSERT INTO warehouse_receipts ...       
    t5     COMMIT (Row 1 persisted)                 INSERT INTO warehouse_receipts ...
    t6                                              COMMIT (Row 2 persisted -> DUPLICATE!)
Because PostgreSQL's default `READ COMMITTED` isolation prevents Worker B from seeing uncommitted rows from Worker A, both checks pass at `t2` and `t3`.
---
## 4. Chosen Two-Layer Defense & Deterministic Response Matrix
HarvestLedger combines a **stable external reference** (`warehouse_id` + `source_message_id`) with an HTTP **`Idempotency-Key`** backed by database uniqueness constraints:
1. **Transport Retry (`Idempotency-Key` matches + identical payload hash):**
   - The second concurrent or delayed request waits on the unique index lock, sees the committed `idempotency_records` row with an identical `request_fingerprint`, and returns **`200 OK`** with the exact original receipt JSON (`rcpt_20261209_0118`).
2. **Repeated Upstream Message (`New Idempotency-Key` + existing `(warehouse_id, source_message_id)` + identical business fields):**
   - If a scheduler re-sends `msg_ndc_20261209_088` under a fresh `Idempotency-Key`, the `UNIQUE (warehouse_id, source_message_id)` constraint prevents a second insert and returns **`200 OK`** referencing the canonical stored receipt.
3. **Conflicting Duplicate (`Same Idempotency-Key` or `(warehouse_id, source_message_id)` + altered payload):**
   - If the fingerprint or quantity differs (e.g., `195` crates instead of `210` crates), the service rejects the request with **`409 Conflict`** so operators or upstream systems immediately investigate the discrepancy.
---
## 5. Repeatable Synthetic Concurrency Verification
To make this defense reproducible without requiring external production infrastructure, `tests/duplicate-receipt-concurrency.test.ts` executes a synthetic parallel burst (`Promise.all`) of **10 concurrent submissions** for the Northside Distribution Centre tomato receipt (`wh_ndc_014`, `sourceMessageId = msg_ndc_20261209_088`, `210` crates against `240` reported crates):
- **Application-only check simulation (with realistic async I/O yield between check and insert):** Fails the invariant — multiple concurrent workers pass the check simultaneously and persist duplicate receipts (`> 1` receipt stored, inflating received totals).
- **Database-enforced unique constraint + idempotency guard:** Passes the invariant across repeated runs — `1` request receives `201 Created`, `9` concurrent duplicates receive `200 OK` with the identical `receiptId`, only `1` receipt row and `1` reconciliation result (`variance = -30`, `DISCREPANCY_SHORTAGE`) exist, and a conflicting concurrent payload (`195` crates) is rejected with `409 Conflict`.
Run the repeatable verification test anytime with:
    npm test -- tests/duplicate-receipt-concurrency.test.ts
