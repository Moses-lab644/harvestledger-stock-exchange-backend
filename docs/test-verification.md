# Test command verification
Command: `npm test` (runs `vitest run`). Recorded 2026-12-09 12:23.
| Run | Change | Exit code | Result |
|---|---|---|---|
| 1. Baseline | none | 0 | 12 tests pass |
| 2. Failure check | health test expected status changed from 200 to 201 | 1 | 1 test fails (expected 200 to be 201), non-zero exit |
| 3. Restored | assertion restored to 200 | 0 | 12 tests pass |
A zero exit code means success and a non-zero code means failure, so callers
(CI, scripts) can detect broken tests.