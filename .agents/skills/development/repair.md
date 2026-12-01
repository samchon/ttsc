# Repair

## Before editing

Read the implementation, callers, contracts and tests to identify the invariants the code owns. Keep each invariant and cost bound that the code's comments record, or replace it explicitly in the same change. Group findings by cause. Trace each cause and fix through consumers, failure and recovery paths, caches, determinism and supported platforms.

## The fix

Fix each cause at its owner and delete the compensations the fix makes unnecessary.

Before the fix lands, run each regression test the repair adds or changes on the unrepaired code. Record the failure it showed where the change records its verification, such as its pull request or commit message. A test that passes there does not guard the defect, so change it until it fails. A test of new behavior that repairs nothing needs no such run.

Verify the corrected and preserved behavior of every affected case with the development checks.
