---
name: review
description: Reviews ttsc changes, including self-reviews.
---

# Review

## Review rules

Each round, read the entire declared scope in the current checkout, including completed features. Trace consumers, tests, generated output, CI and supported platforms. For document- or skill-only changes, review only the diff.

- Judge a change by the laws it must satisfy and its counted cost, never by identity with the output it replaces.
- Judge exact parity and deterministic [work-count guards](../development/testing/unit.md#work-count-guards) under [measurement](../optimization/measurement.md#judge-the-change). Reject wall-clock timing tests, raised timeouts and weakened tolerances.
- Check dependency order, public entry-point imports and layout under [conventions](../development/convention.md). Check single ownership, responsibilities and legacy forms under [implementation](../development/implementation.md). Search the repository for a second copy of each rule the change touches.
- Demand the proof for each guard, check or branch a change removes.
- Review Evidence-covered code once under [contracts](../contracts/SKILL.md). Check that each answer is true and complete.
- For a finding based on the [writing rules](../prompting/documentation.md), name the misreading it causes. Discard unsupported preferences.

Include pre-existing defects in scope. Report those outside it. Fix findings under the [workflow](../development/workflow.md#rounds) until a round finds none. When findings recur, check the design and simplify or revert it. Give reviewers the decisions settled in prior rounds.

## Overall self-review

Review the base-to-head diff and uncommitted work. Report the single Evidence pass, the final round's open findings, every check that could not run and every claim not yet proven on a real host.

## Individual self-review

Review one pushed commit's diff as the declared scope.
