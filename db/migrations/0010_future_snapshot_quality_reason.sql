-- Migration: 0010_future_snapshot_quality_reason.sql
-- Adds FUTURE_SNAPSHOT_TIMESTAMP to allowed quality reason codes for ACCEPTED_REVIEW_REQUIRED
-- and drops chk_snapshots_created_after_submitted so excessively future-dated supplier submissions
-- can be durably accepted for operator follow-up review with their original submitted_at preserved.
ALTER TABLE stock_snapshots
  DROP CONSTRAINT IF EXISTS chk_snapshots_created_after_submitted;
ALTER TABLE stock_snapshots
  DROP CONSTRAINT IF EXISTS chk_snapshots_quality_reason_code;
ALTER TABLE stock_snapshots
  DROP CONSTRAINT IF EXISTS chk_snapshots_quality_status_reason_pair;
ALTER TABLE stock_snapshots
  ADD CONSTRAINT chk_snapshots_quality_reason_code
  CHECK (
    quality_reason_code IN (
      'WITHIN_STALE_THRESHOLD',
      'STALE_SNAPSHOT_SUBMISSION',
      'ZERO_REPORTED_QUANTITY',
      'FUTURE_SNAPSHOT_TIMESTAMP',
      'NOT_ASSESSED'
    )
  );
ALTER TABLE stock_snapshots
  ADD CONSTRAINT chk_snapshots_quality_status_reason_pair
  CHECK (
    (
      status = 'ACCEPTED_FOR_USE'
      AND quality_reason_code = 'WITHIN_STALE_THRESHOLD'
      AND quality_assessed_at IS NOT NULL
    )
    OR (
      status = 'ACCEPTED_REVIEW_REQUIRED'
      AND quality_reason_code IN ('STALE_SNAPSHOT_SUBMISSION', 'ZERO_REPORTED_QUANTITY', 'FUTURE_SNAPSHOT_TIMESTAMP')
      AND quality_assessed_at IS NOT NULL
    )
    OR (
      status IN ('PENDING_RECEIPT', 'RECONCILED')
      AND (
        (quality_reason_code = 'NOT_ASSESSED' AND quality_assessed_at IS NULL)
        OR (
          quality_reason_code IN ('WITHIN_STALE_THRESHOLD', 'STALE_SNAPSHOT_SUBMISSION', 'ZERO_REPORTED_QUANTITY', 'FUTURE_SNAPSHOT_TIMESTAMP')
          AND quality_assessed_at IS NOT NULL
        )
      )
    )
  );
COMMENT ON COLUMN stock_snapshots.quality_reason_code IS
  'Enumerated reason code explaining the recorded snapshot quality status (WITHIN_STALE_THRESHOLD, STALE_SNAPSHOT_SUBMISSION, ZERO_REPORTED_QUANTITY, FUTURE_SNAPSHOT_TIMESTAMP, or NOT_ASSESSED).';
