# Plain review

[The README](../../../../benchmarks/evidence/README.md) documents the Review boundary, its attempts and the hand-written verdict. The cell must never learn it is judged or by what.

A verdict answers only the two questions in `EvidenceBenchmarkInspection.ts`. They ask whether the review loop ran to dryness and whether the tests follow the workspace's testing rules. Style, formatting and commit hygiene are never grounds.

A new file under `supervision/` is the only sign a decision landed. Never edit one, or count attempts from `instructionPlan`. If the inspection cannot decide, resume to retry. After the third failure, write a verdict with only `decision` and `rationale`, and resume the same run.

Under `--review-ledger`, only the six `review_*` tools earn review credit, and a stop for a verdict is expected. Report the generator's totals, never hand-computed ones.
