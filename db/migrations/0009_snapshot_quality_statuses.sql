-- Migration: 0009_snapshot_quality_statuses.sql
-- Extends stock_snapshots with auditable processing quality outcomes (status, quality_reason_code,
-- quality_assessed_at) while preserving supplier-submitted source evidence unmodified.
-- Historical rows that existed prior to this migration are explicitly marked NOT_ASSESSED with a NULL
-- quality_assessed_at timestamp and kept in non-usable lifecycle status (PENDING_RECEIPT / RECONCILED)
-- so an unassessed snapshot can never be marked ACCEPTED_FOR_USE.
ALTER TABLE stock_snapshots
  ADD COLUMN IF NOT EXISTS quality_reason_code VARCHAR(48),
  ADD COLUMN IF NOT EXISTS quality_assessed_at TIMESTAMPTZ;
UPDATE stock_snapshots
SET
  quality_reason_code = 'NOT_ASSESSED',
  status = CASE WHEN status = 'ACCEPTED_FOR_USE' THEN 'PENDING_RECEIPT' ELSE status END
WHERE quality_reason_code IS NULL;
ALTER TABLE stock_snapshots
  ALTER COLUMN quality_reason_code SET DEFAULT 'NOT_ASSESSED',
  ALTER COLUMN quality_reason_code SET NOT NULL;
ALTER TABLE stock_snapshots
  DROP CONSTRAINT IF EXISTS stock_snapshots_status_check;
ALTER TABLE stock_snapshots
  DROP CONSTRAINT IF EXISTS chk_snapshots_assessed_after_submitted;
ALTER TABLE stock_snapshots
  ADD CONSTRAINT stock_snapshots_status_check
  CHECK (status IN ('ACCEPTED_FOR_USE', 'ACCEPTED_REVIEW_REQUIRED', 'PENDING_RECEIPT', 'RECONCILED'));
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'stock_snapshots'::regclass
      AND conname = 'chk_snapshots_quality_reason_code'
  ) THEN
    ALTER TABLE stock_snapshots
      ADD CONSTRAINT chk_snapshots_quality_reason_code
      CHECK (
        quality_reason_code IN (
          'WITHIN_STALE_THRESHOLD',
          'STALE_SNAPSHOT_SUBMISSION',
          'ZERO_REPORTED_QUANTITY',
          'NOT_ASSESSED'
        )
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'stock_snapshots'::regclass
      AND conname = 'chk_snapshots_quality_status_reason_pair'
  ) THEN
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
          AND quality_reason_code IN ('STALE_SNAPSHOT_SUBMISSION', 'ZERO_REPORTED_QUANTITY')
          AND quality_assessed_at IS NOT NULL
        )
        OR (
          status IN ('PENDING_RECEIPT', 'RECONCILED')
          AND (
            (quality_reason_code = 'NOT_ASSESSED' AND quality_assessed_at IS NULL)
            OR (
              quality_reason_code IN ('WITHIN_STALE_THRESHOLD', 'STALE_SNAPSHOT_SUBMISSION', 'ZERO_REPORTED_QUANTITY')
              AND quality_assessed_at IS NOT NULL
            )
          )
        )
      );
  END IF;
END$$;
COMMENT ON COLUMN stock_snapshots.status IS
  'Service-assessed processing status (ACCEPTED_FOR_USE, ACCEPTED_REVIEW_REQUIRED, PENDING_RECEIPT, or RECONCILED).';
COMMENT ON COLUMN stock_snapshots.quality_reason_code IS
  'Enumerated reason code explaining the recorded snapshot quality status (WITHIN_STALE_THRESHOLD, STALE_SNAPSHOT_SUBMISSION, ZERO_REPORTED_QUANTITY, or NOT_ASSESSED for pre-migration historical rows).';
COMMENT ON COLUMN stock_snapshots.quality_assessed_at IS
  'Service-generated UTC timestamp recording when snapshot quality assessment actually occurred (NULL for pre-migration unassessed historical rows; independent of producer clock skew on submitted_at).';
