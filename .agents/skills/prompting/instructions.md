# Instructions

Apply the [writing rules](documentation.md).

Change `AGENTS.md` or a skill only on explicit user orders. Otherwise propose the change.

## What belongs in a skill

Each sentence in `AGENTS.md` or a skill must pass all three tests.

1. It is the field's standard practice or a recorded decision.
   - Record project decisions only where project instructions specify.
   - User policies on agent work count as recorded decisions wherever stated. Examples include team sizes, intervals, authorizations, push and commit rules, and language or naming bans.
   - Never delete a recorded decision for being numeric or resembling a preference.
2. It holds for every task of its kind, never for one session, campaign, incident, task list or fixture.
3. It states what to do or check.
   - Remove descriptions of current implementations, such as constants, formulas, API call order, revision hashes or folder listings.

When shortening, preserve every passing rule unless its [owner](structure.md#rule-ownership) or an executable check already holds it or [content rules](documentation.md#content) exclude it. Check that the same cases and counterexamples still lead to the same decisions.

## Task instructions

- Give the deliverable, recipient, acceptance checks, choices reserved for the user and delegated decisions to report.
- Give the default route first, then alternatives with their conditions.
- For each step producing an output, state that output and the decisions the step owns. Link the checks that verify it.
- Prescribe a method only when it prevents a known failure.

## Quality checks

- State each check as one verifiable assertion with its exceptions.
- Say whether a list of failures is exhaustive.
- Check omission and excess together when both can cause failure.
- Enforce machine-decidable universal rules by extending an existing hook or executable check. Update it and its instructions together.
- Add a new gate, approval file, hook or CI job only on the user's order.

## Contracts

Put a rule that every Evidence-selected declaration must meet in the responsible [contract](../contracts/SKILL.md) item. Group judgments that share the task, respondent, proof and repair owner, and give the overall outcome its own item. Record the support and limits of a new quality claim before adopting it.

## Model configuration

- Keep model, effort and tool settings in run configuration, never in skills or task instructions.
- Write instructions that stay valid across models and runtime updates.
