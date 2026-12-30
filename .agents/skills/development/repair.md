# Repair

## Before editing

Read the implementation, callers, contracts and tests to identify the invariants the code owns. Keep each invariant and cost bound that the code's comments record, or replace it explicitly in the same change.

Find the first contract violation at its owning entry point and check an observation that could disprove its suspected cause before editing. Hold inputs and acceptance criteria fixed when comparing causes.

When a fix fails its round, inspect the responsible part's design and simplify or revert it before another fix.

Trace each cause and its fix through consumers, copies, failure and recovery paths, caches, determinism and supported platforms.

## The fix

Change, replace or delete defective logic at its owner, however much code this removes. Never retain a defect behind a new branch, special case, fallback, guard, clamp, retry, flag or adapter. Remove all compensations the fix makes unnecessary, including earlier ones for the same cause.

When copies of one rule share the defect, join them at one owner in the same change.

Remove an existing guard only with a proof that its state cannot occur. An unexecuted line is no proof.

Read the diff before committing. Redo fixes that add code around unchanged defective lines. Report any required redesign beyond the assignment instead of patching.

## Verification

Before the fix lands, run each regression test the repair adds or changes on the unrepaired code. Record the failure it showed where the change records its verification, such as its pull request or commit message. A test that passes there does not guard the defect, so change it until it fails. A test of new behavior that repairs nothing needs no such run.

Check the corrected and preserved behavior of every affected case in the next round.
