# Unit tests

## What to test

Test each guarantee on the smallest input that exercises it, even across package calls. Reproduce a defect of a whole host at the responsible operation.

Never assert only existence or type, repeat the implementation's formula or echo a fixture. A constant, getter, copy or wrapper gets no test of its own. Test it and small private helpers through their callers.

Start no process, native build or real host in a unit test.

## Regression tests

For each guarantee a change adds, repairs or risks, keep a test that proves it now and catches a specific future failure. Reuse existing cases that do both. Assert all relevant results, boundaries, ordered findings, state transitions and side effects that expose the failure to the caller. Leave implementation choices open.

For example, if rejection must preserve a value, the error alone cannot prove it. Store a value, submit an invalid replacement, check the finding and read back the original. For a [repair](../repair.md#verification), confirm the test catches the original defect.

## Cases

Cover distinct decisions, boundaries and interactions. Omit redundant combinations of independent inputs when one case can check each guarantee separately.

- Run every row of a table even after one fails, so that one run shows all failures.
- For a [ported algorithm](../foreign-source.md), cover the upstream test cases that its contract admits.
- For code that reads syntax, include incomplete source and nodes, symbols and types the compiler leaves out.
- At the owning operation, check domain conditions and the findings for each violation.
- For a [reused result](../../optimization/reuse.md#test), repeat a call after a changed, a failed and an unrelated one. Require the result of the call run alone.
- For static errors, combine independent faults with a check that one of them blocks. Assert the full ordered findings.

Walk each new or changed expectation through the code by hand before committing. CI is no substitute for deriving it.

## Expectations

Derive each expectation independently of the code under test, by hand, from an invariant, from a specification or from a published reference. Compare a pure optimization with its unoptimized baseline by exact equality.

## Work-count guards

Test each optimization through the consumer's path. Check the result, ordered findings and a deterministic upper bound on work derived from the input and requested result. Verify that the bound rejects restored unnecessary work and allows cheaper algorithms.

Count reads, probes, evaluations, builds, cache hits or allocated bytes at an existing boundary. Never judge cost by elapsed time. Never widen tolerances, raise timeouts or weaken gates to pass.

Where the operation selects inputs, count visits per input. Require zero executions for work the request must skip and a positive count after a change requires it. For [reuse](../../optimization/reuse.md#test), count recomputations across requests and edits.

For growth guarantees or shape-dependent costs, check the bound at N and 2N. Compare shapes that affect cost, such as balanced and skewed trees or distinct and tied keys. Hold output size fixed where possible.

For [pending work](../../optimization/work.md#pending-work), stall or fail a consumer and complete requests out of order. Check peak live handles, resource lifetime and publication order. Where one request can supersede another, do so with and without a remaining reader. Count stages started after cancellation and require no stale publication.

## Suites

Open each case's doc comment with a `Verifies` headline and its reason, then two to four numbered steps.

Observe through the product's entry points or output. Never replace `fs` functions, globals or `process.env` in a test.

Put a Go unit test in a `*_test.go` beside its package, with one `Test*` per file.

Where an operation needs real files, use a temporary folder outside the checkout and remove it afterwards. Give setup and helpers that several cases share one owner. Never put a fixture choice, a counter or another test-only parameter into production code.

Preserve triggers, covered intervals and assertions that catch defects when reducing a case. Keep a failed or unfinished case open until its replacement verifies the same guarantees.
