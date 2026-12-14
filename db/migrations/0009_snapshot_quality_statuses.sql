-- Migration: 0009_snapshot_quality_statuses.sql
-- Extends stock_snapshots with auditable processing quality outcomes (status, quality_reason_code,
-- quality_assessed_at) while preserving supplier-submitted source evidence unmodified.
ALTER TABLE stock_snapshots
  ADD COLUMN IF NOT EXISTS quality_reason_code VARCHAR(48) NOT NULL DEFAULT 'WITHIN_STALE_THRESHOLD',
  ADD COLUMN IF NOT EXISTS quality_assessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE stock_snapshots
  ALTER COLUMN status SET DEFAULT 'ACCEPTED_FOR_USE';
ALTER TABLE stock_snapshots
  DROP CONSTRAINT IF EXISTS stock_snapshots_status_check;
ALTER TABLE stock_snapshots
  ADD CONSTRAINT stock_snapshots_status_check
  CHECK (status IN ('ACCEPTED_FOR_USE', 'ACCEPTED_REVIEW_REQUIRED', 'PENDING_RECEIPT', 'RECONCILED'));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_snapshots_quality_reason_code') THEN
    ALTER TABLE stock_snapshots
      ADD CONSTRAINT chk_snapshots_quality_reason_code
      CHECK (quality_reason_code IN ('WITHIN_STALE_THRESHOLD', 'STALE_SNAPSHOT_SUBMISSION', 'ZERO_REPORTED_QUANTITY'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_snapshots_quality_status_reason_pair') THEN
    ALTER TABLE stock_snapshots
      ADD CONSTRAINT chk_snapshots_quality_status_reason_pair
      CHECK (
        (status = 'ACCEPTED_FOR_USE' AND quality_reason_code = 'WITHIN_STALE_THRESHOLD')
        OR (status = 'ACCEPTED_REVIEW_REQUIRED' AND quality_reason_code IN ('STALE_SNAPSHOT_SUBMISSION', 'ZERO_REPORTED_QUANTITY'))
        OR (status IN ('PENDING_RECEIPT', 'RECONCILED'))
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_snapshots_assessed_after_submitted') THEN
    ALTER TABLE stock_snapshots
      ADD CONSTRAINT chk_snapshots_assessed_after_submitted
      CHECK (quality_assessed_at >= submitted_at);
  END IF;
END$$;
COMMENT ON COLUMN stock_snapshots.status IS
  'Service-assessed processing status (ACCEPTED_FOR_USE, ACCEPTED_REVIEW_REQUIRED, PENDING_RECEIPT, or RECONCILED).';
COMMENT ON COLUMN stock_snapshots.quality_reason_code IS
  'Enumerated reason code explaining the recorded snapshot quality status (WITHIN_STALE_THRESHOLD, STALE_SNAPSHOT_SUBMISSION, ZERO_REPORTED_QUANTITY).';
COMMENT ON COLUMN stock_snapshots.quality_assessed_at IS
  'Service-generated UTC timestamp recording when snapshot quality assessment occurred.';