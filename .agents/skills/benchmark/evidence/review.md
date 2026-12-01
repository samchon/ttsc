# Plain review

[The README](../../../../benchmarks/evidence/README.md) documents the Review boundary: the inspecting thread, three inspection attempts, the hand-written verdict and four supplementation attempts. The cell must never learn it is judged or by what.

A verdict answers only the two questions worded in `EvidenceBenchmarkInspection.ts`:

1. Did the review loop run to dryness?
   - Every round read the full scope, and the last round changed nothing.
2. Do the tests follow the workspace's own testing rules?
   - Failures: one test for many operations, no assertion, pinned output.

Style, formatting and commit hygiene are observations, never grounds.

- A new file under `supervision/` is the only sign a decision landed.
- Never edit a `supervision/` file.
- Never read `instructionPlan` to count remaining attempts.
- If the inspection cannot decide, resume to retry.
- After the third failure, write a verdict with only `decision` and `rationale`.
  - Then resume the same run.
- Under `--review-ledger`, only the six `review_*` tools earn review credit.
  - A stop for a verdict is expected there.
- Report the generator's totals, never hand-computed ones.
