# Architecture Decision & Defense: Duplicate-Receipt Protection Design
## 1. Problem Statement & Business Invariant
Warehouse intake endpoints (`POST /api/v1/warehouse-receipts`) receive deliveries over intermittent connections where retries and near-concurrent duplicate requests frequently occur.
- **Required Receipt Identity (Supplier-Scoped):** A physical receipt is uniquely identified by the composite pair **`(supplier_id, external_receipt_ref)`**—combining the supplier reference (`supplier_id`) with the supplier/delivery external receipt reference (`external_receipt_ref`).
- **Core Business Invariant:** For any given `(supplier_id, external_receipt_ref)`, **at most one canonical receipt record** may ever be persisted and eligible for inventory-affecting reconciliation processing.
---
## 2. Comparison of Candidate Approaches
| Candidate Approach | Mechanism | Behavior on Retry & Near-Concurrent Submissions | Verdict |
| :--- | :--- | :--- | :--- |
| **Option A: Application-Only Pre-Insert Lookup** | Service executes `SELECT 1 FROM warehouse_receipts WHERE supplier_id = $1 AND external_receipt_ref = $2` before running `INSERT`. | **Fails under near-concurrent load (TOCTOU Race):** Two simultaneous requests—whether on different worker threads or **separate application instances**—both run `SELECT` before either commits, both see zero rows, and both insert duplicate receipts for the same `(supplier_id, external_receipt_ref)`. | **Rejected** — Cannot enforce uniqueness across concurrent requests or multiple horizontally scaled application instances. |
| **Option B: PostgreSQL Unique Constraint + Explicit Idempotency & Conflict Handling (Chosen)** | Enforces `UNIQUE (supplier_id, external_receipt_ref)` on `warehouse_receipts` (alongside `PRIMARY KEY (idempotency_key)` on `idempotency_records`) inside a PostgreSQL transaction, paired with canonical payload hashing. | **Safe across single and multi-instance deployments:** PostgreSQL acts as the single shared authority. Competing inserts for the same `(supplier_id, external_receipt_ref)` serialize at the database unique index lock: the first commits (`201 Created`), an identical retry replays the stored receipt (`200 OK`), and a conflicting payload fails explicitly (`409 Conflict`). | **Accepted** — Enforces the invariant at the shared database boundary across all application instances, subject to the explicit limitations documented below. |
### Explicit Limitations & Trade-Offs of `UNIQUE (supplier_id, external_receipt_ref)`
While `UNIQUE (supplier_id, external_receipt_ref)` prevents concurrent race conditions and silent overwrites, it carries two explicit operational limitations that future implementers and integrations must account for:
1. **Reliance on Upstream External Reference Stability:**
   - **Assumption & Limitation:** This uniqueness rule assumes the upstream warehouse or supplier integration preserves the exact same `external_receipt_ref` across all retries of a physical delivery. If a buggy client generates a new `external_receipt_ref` on every HTTP retry (e.g., using a random per-attempt UUID instead of a stable dock-receipt ID), the database constraint cannot recognize the retry as a duplicate and will persist a second receipt (`201 Created`).
   - **Mitigation:** Integration contracts must require `external_receipt_ref` to be bound to the physical dock intake event rather than the HTTP request attempt.
2. **Genuinely Corrected Receipts Require a Separate Future Policy:**
   - **Limitation:** Because any payload change under an existing `(supplier_id, external_receipt_ref)` triggers `409 Conflict` (`DUPLICATE_EXTERNAL_RECEIPT_CONFLICT`), the uniqueness rule alone cannot distinguish an accidental conflicting retry from a **legitimate post-intake quantity correction** (for example, a dock supervisor recounting `210` crates as `215` crates and re-sending the same `external_receipt_ref`).
   - **Current Behavior vs. Future Policy Decision:** In v1, rejecting all differing payloads with `409 Conflict` deliberately prioritizes audit immutability over automatic overwrites. How genuinely corrected receipts should be submitted and reconciled (e.g., via an explicit amendment/correction endpoint or superseding adjustment record) remains an **open policy decision for a future sprint**.
### Why Pre-Insert Lookups Race Across Application Instances
    Time   App Instance 1 (sup_gvp_001, ext_rcpt_20261209_088)    App Instance 2 (Concurrent Retry: same identity)
    ----   ---------------------------------------------------    ------------------------------------------------
    t1     BEGIN                                                  BEGIN
    t2     SELECT ... WHERE supplier_id=$1 AND external_receipt_ref=$2 -> 0 rows
    t3                                                            SELECT ... WHERE supplier_id=$1 AND external_receipt_ref=$2 -> 0 rows
    t4     INSERT INTO warehouse_receipts (210 crates)
    t5     COMMIT (Receipt #1 persisted)                          INSERT INTO warehouse_receipts (210 crates)
    t6                                                            COMMIT (Receipt #2 persisted -> DUPLICATE!)
Because separate application instances share no in-memory locks and PostgreSQL's default `READ COMMITTED` isolation hides uncommitted rows, pre-insert lookups inevitably race when retries arrive close together. Putting `UNIQUE (supplier_id, external_receipt_ref)` in PostgreSQL delegates mutual exclusion to the shared database engine.
---
## 3. Deterministic Duplicate & Conflict Response Rules
When a receipt arrives for `(supplier_id, external_receipt_ref)` (e.g., `("sup_gvp_001", "ext_rcpt_20261209_088")`), the service enforces three deterministic outcomes:
| Submission Case | Identity Match | Business Payload Equivalence | HTTP Response & Inventory Eligibility |
| :--- | :--- | :--- | :--- |
| **1. First Delivery** | New `(supplier_id, external_receipt_ref)` | Valid new receipt (`210` crates) | **`201 Created`** — Persists the single canonical receipt eligible for inventory reconciliation. |
| **2. Identical Retry / Replay** | Existing `(supplier_id, external_receipt_ref)` (via same or new `Idempotency-Key`) | Identical (`snapshotId`, `sku`, `unit`, `receivedQuantity = 210`, `receivedAt`) | **`200 OK`** — Returns the existing canonical receipt (`rcpt_20261209_0118`). **Does NOT create a second receipt eligible for inventory-affecting processing.** |
| **3. Conflicting Duplicate** | Existing `(supplier_id, external_receipt_ref)` | Different business data (e.g., `receivedQuantity = 195` instead of `210`) | **`409 Conflict`** (`DUPLICATE_EXTERNAL_RECEIPT_CONFLICT`) — Rejects the conflicting payload so operators investigate. **Does NOT create a second receipt eligible for inventory-affecting processing.** |
---
## 4. Executable-Ready PostgreSQL Constraint & Proof SQL
Because the current service baseline does not yet run a live PostgreSQL instance in CI/test runs, the executable-ready DDL and concurrency proof SQL below define the exact database boundary to be applied when migrations are introduced:
    -- 1. Executable-ready DDL enforcing supplier-scoped external receipt uniqueness
    CREATE TABLE IF NOT EXISTS warehouse_receipts (
      receipt_id            VARCHAR(64)  PRIMARY KEY,
      snapshot_id           VARCHAR(64)  NOT NULL,
      supplier_id           VARCHAR(64)  NOT NULL,
      external_receipt_ref  VARCHAR(128) NOT NULL,
      warehouse_id          VARCHAR(64)  NOT NULL,
      sku                   VARCHAR(64)  NOT NULL,
      unit                  VARCHAR(32)  NOT NULL,
      received_quantity     INTEGER      NOT NULL CHECK (received_quantity >= 0),
      received_at           TIMESTAMPTZ  NOT NULL,
      created_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_warehouse_receipts_supplier_external_ref
        UNIQUE (supplier_id, external_receipt_ref)
    );
    -- 2. Executable-ready proof query: Session 1 succeeds; Session 2 blocks on unique index lock
    --    and fails with SQLSTATE 23505 (unique_violation), which the service maps to 200 OK or 409 Conflict.
    INSERT INTO warehouse_receipts (
      receipt_id, snapshot_id, supplier_id, external_receipt_ref,
      warehouse_id, sku, unit, received_quantity, received_at
    ) VALUES (
      'rcpt_20261209_0118', 'snap_20261209_0042', 'sup_gvp_001', 'ext_rcpt_20261209_088',
      'wh_ndc_014', 'sku_tomato_roma_crate', 'crates', 210, '2026-12-09T11:15:00Z'
    );
    -- Competing insert with identical (supplier_id, external_receipt_ref) triggers SQLSTATE 23505:
    -- ERROR: duplicate key value violates unique constraint "uq_warehouse_receipts_supplier_external_ref"
---
## 5. Deferred PostgreSQL Integration-Test Plan
Once the PostgreSQL schema migration and `DATABASE_URL` test harness are enabled in the upcoming database sprint, this design will be verified against a real PostgreSQL instance using the following deferred integration test suite (`tests/integration/warehouse-receipts-db.integration.test.ts`):
1. **Test 1 — Concurrent Multi-Connection Burst (`Promise.all` across 10 `pg.Pool` clients):**
   - Fire 10 simultaneous `POST /api/v1/warehouse-receipts` requests (simulating multiple application instances) with `supplierId = "sup_gvp_001"` and `externalReceiptRef = "ext_rcpt_20261209_088"` (`210` crates).
   - **Expected PostgreSQL Outcome:** Exactly 1 `INSERT` commits (`201 Created`); the remaining 9 transactions serialize on `uq_warehouse_receipts_supplier_external_ref`, catch `23505`, read the committed canonical row, and return `200 OK`. `SELECT COUNT(*) FROM warehouse_receipts WHERE supplier_id = 'sup_gvp_001' AND external_receipt_ref = 'ext_rcpt_20261209_088'` equals **`1`**.
2. **Test 2 — Conflicting Duplicate Rejection (`409 Conflict`):**
   - Submit a follow-up request with `supplierId = "sup_gvp_001"`, `externalReceiptRef = "ext_rcpt_20261209_088"`, and altered `receivedQuantity = 195`.
   - **Expected PostgreSQL Outcome:** Rejected with `409 Conflict`; row count remains **`1`** and inventory-affecting reconciliation quantity remains `210` crates (`variance = -30`).
---
## 6. Repeatable In-Memory Concurrency Verification (Current Baseline)
Until PostgreSQL migrations are added, `tests/duplicate-receipt-concurrency.test.ts` provides a repeatable synthetic benchmark comparing an application-only `(supplier_id, external_receipt_ref)` lookup against a constraint-enforcing store across 10 parallel requests:
    npm test -- tests/duplicate-receipt-concurrency.test.ts

