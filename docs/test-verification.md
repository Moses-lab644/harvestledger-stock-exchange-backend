# Test command verification
Command: `npm test` (runs `vitest run`). Recorded 2026-12-09 12:23.
| Run | Change | Exit code | Result |
|---|---|---|---|
| 1. Baseline | none | 0 | 12 tests pass |
| 2. Failure check | health test expected status changed from 200 to 201 | 1 | 1 test fails (expected 200 to be 201), non-zero exit |
| 3. Restored | assertion restored to 200 | 0 | 12 tests pass |
A zero exit code means success and a non-zero code means failure, so callers
(CI, scripts) can detect broken tests.
## Sprint Month 3-1 Persistence Readiness & Recovery Run (`2026-12-10`)
- `npm run build` (`tsc`): exit code `0`.
- `npm test` (`vitest run`): exit code `0` — `18 passed | 1 skipped (19)` test files (`70 passed | 7 skipped (77)` tests), including `tests/persistence-readiness-recovery.test.ts`, `tests/v1-health-contract.test.ts`, `tests/centralized-error-handling.test.ts`, `tests/composition-structure.test.ts`, and `tests/database-config.test.ts`.