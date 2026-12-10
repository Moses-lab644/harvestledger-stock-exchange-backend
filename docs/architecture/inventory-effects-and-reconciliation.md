# Inventory Effects, Reconciliation Results & Processing-State Evidence
## 1. Separation of Operational Records
HarvestLedger models **warehouse receipts**, **inventory effects**, and **reconciliation results** as three distinct relational entities rather than collapsing them onto a single row:
| Entity / Table | Operational Responsibility | Explicit Processing-State Evidence |
| :--- | :--- | :--- |
| **`warehouse_receipts`** | Records the accepted physical dock intake (`receipt_id`, `snapshot_id`, `supplier_id`, `sku`, `received_quantity >= 1`, `source_message_id`, `external_receipt_ref`). | Presence of row proves receipt acceptance at the warehouse dock. |
| **`inventory_ledger_entries`** | Durable record of the authoritative warehouse stock quantity change (`quantity_delta >= 1`, `effect_type`, `source_message_id`, `posted_at`, `UNIQUE (receipt_id)`). | `effect_status` IN `('PENDING_POSTING', 'POSTED', 'REVERSED')` explicitly distinguishes accepted receipts whose stock delta is still pending from posted ledger entries. |
| **`reconciliation_results`** | Durable comparison between supplier expectation (`reported_quantity`) and accepted warehouse intake (`received_quantity`), storing `variance_quantity = received_quantity - reported_quantity`. | `status` IN `('MATCHED', 'DISCREPANCY_SHORTAGE', 'DISCREPANCY_OVERAGE')`, `processing_state` IN `('PENDING_RECONCILIATION', 'COMPLETED', 'FAILED')`, `follow_up_status`, and `failure_reason`. |
---
## 2. Diagnostic Investigation States (`inspectReceiptProcessingState`)
By inspecting the three tables together, operators can diagnose exact processing progress without guessing:
1. **`RECEIPT_ACCEPTED_EFFECT_MISSING`**: `warehouse_receipts` row exists, but no `inventory_ledger_entries` row has been created yet.
2. **`EFFECT_PENDING_POSTING`**: Ledger entry exists with `effect_status = 'PENDING_POSTING'` (stock balance not yet incremented).
3. **`EFFECT_POSTED_RECONCILIATION_PENDING`**: Ledger entry is `'POSTED'`, while `reconciliation_results.processing_state = 'PENDING_RECONCILIATION'`.
4. **`RECONCILIATION_FAILED`**: Reconciliation evaluation recorded `processing_state = 'FAILED'` with diagnostic `failure_reason`.
5. **`FULLY_RECONCILED`**: Both `effect_status = 'POSTED'` and `processing_state = 'COMPLETED'` are recorded.
---
## 3. Seeded Reference Examples (`db/migrations/0003_inventory_effects_and_reconciliation.sql`)
- **Shortage Discrepancy (`rcpt_20261209_0118`):** `240` reported vs. `210` received -> `led_20261209_0118` (`+210`, `POSTED`) and `rec_20261209_0089` (`variance_quantity = -30`, `DISCREPANCY_SHORTAGE`, `COMPLETED`, `follow_up_status = 'OPEN'`).
- **Matched Shipment (`rcpt_20261209_0119`):** `150` reported vs. `150` received -> `led_20261209_0119` (`+150`, `POSTED`) and `rec_20261209_0090` (`variance_quantity = 0`, `MATCHED`, `COMPLETED`, `follow_up_status = 'NOT_REQUIRED'`).
- **Incomplete / Pending Pipeline (`rcpt_20261209_0120`):** `led_20261209_0120` (`effect_status = 'PENDING_POSTING'`) and `rec_20261209_0091` (`processing_state = 'PENDING_RECONCILIATION'`), demonstrating explicit visibility of incomplete work.
