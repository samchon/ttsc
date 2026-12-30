# Measure the cost

## Find the cause

Prove every optimization with deterministic [work-count guards](../development/testing/unit.md#work-count-guards) and exact parity unit tests. Count operations before adding a store or an index. Run no local benchmark, profile or wall-clock timing unless the user explicitly orders one. Mark any performance claim without a work-count unit test or a CI comparison as not proven. [Judge every change](#judge-the-change).

Count calls, visits, allocations and distinct inputs at existing boundaries. Trace results to their readers and count used and unused results separately.

## Judge the change

- Verify all reasonable changes in scope together on the same inputs, workload and settings against one consistent baseline.
- Check cold preparation, first read, repeated reads and edits separately where they occur. Record peak and retained memory separately.
- When a change shifts cost to a later stage, repair that stage too and commit both together.
- After a skip, a store, a data-structure change or a stage move, require exact parity of results and findings.
- Compare elapsed time and memory only in CI, with both versions alternating on one machine, as the [performance benchmark](../benchmark/performance.md) does.
- Keep every correct work reduction, however small. Remove a change only if its result is wrong or it adds work without a greater saving elsewhere.
- Claim only what the unit tests and CI comparisons establish.

## Guard the saving

A benchmark covers only the revisions measured. Later changes can restore unnecessary work without changing the result. Keep a deterministic work-count guard in a unit test that bounds work per request and allows cheaper algorithms. Give it a control that fails on the unoptimized path.

For example, request one of two independent files from a fresh project. Require a read of the requested file and none of the other. If the reader promises reuse, repeat the request and require no read. Change the file and require a fresh read and the new value.
