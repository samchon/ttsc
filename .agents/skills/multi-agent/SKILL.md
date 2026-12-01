---
name: multi-agent
description: Governs subagent supervision, worker autonomy, audits and resumption.
---

# Multi-agent

## Supervision

The supervisor manages its workers directly. It assigns scopes, relays between the user and the workers, routes needs, audits and pushes audited revisions.

The supervisor does no other work. It researches nothing, reads only its instructions, worker reports and audit evidence, and writes only briefs, messages and audit reports.

Relay each user order or suggestion verbatim and at once to every worker it applies to.

### Autonomy

Within its scope, a worker chooses sources, design and method, then edits, verifies and commits. It never asks the supervisor to approve or confirm anything within its scope. When a worker asks anyway, return the decision to it.

A worker sends out only results and these needs:

- A change to a source another worker owns
- A decision the project's instructions reserve for the user
- A blocker whose cause lies outside its scope

A worker follows the [workflow](../development/workflow.md) and never stops before its mission is complete, as [no waiting](../development/workflow.md#no-waiting) states. An open need never pauses it either.

### Roster

Size the roster by the sources that change independently, not by the amount of work.

- Ownership
  - Give each source one writer.
  - Give each cause one owner, even when its fix spans files.
  - Assign every uncommitted change to the owner of its paths.
- Roster changes
  - Merge workers whose work overlaps or shares a mutable input.
  - Split a worker whose tasks share no source or mutable input.
  - Start a worker for new work that no current scope covers.
  - Stop a worker whose scope has no work left.
- Shared dependencies
  - Run workers in parallel when their sources only use public interfaces.
  - Keep one writer for the sources other workers depend on.
    - A change there moves every dependent worker's results.
  - Add a writer there only for a part sharing no source or measurement.

### Starting workers

Start every worker as a new subagent. Give it a self-contained brief with its scope, the user's rules and the autonomy, audit and shared-checkout terms.

Resume a subagent only under [Continuing](#continuing). Never resume or relaunch one the user stopped.

### Shared checkout

When workers share a checkout, each keeps its source code and packages only in committed files, and writes no scratch, log or overlay anywhere.

Report a change that moves results or cost at once if it sat in the tree during another worker's measurement.

### Audits

The supervisor controls workers only through audits of work already done. It approves nothing in advance.

Audit every 10 minutes from the first assignment. Bound every wait by the next audit, and keep the cadence when one runs late.

Read each clock time you write from the system clock in the same step, with its offset.

1. Inspect the work.
   - Read the actual diff, commits, new files and live process state.
   - Compare scope, decisions and method with the user's rules and skills.
   - List requests to approve or confirm anything within a worker's scope.
   - Check the roster, each shared source's writer and run times.
   - Read the latest completed checks, logs and artifacts.
   - Verify the revision, case and files behind each result.
2. Correct the findings.
   - Send each owner its findings grouped by cause, with locations and rules.
   - Have the owner revert each violating change and research its cause again.
   - Keep verified independent work.
   - Replace a worker that repeats a corrected violation.
   - Recheck open findings at the next audit.
3. Apply the [Roster](#roster) rules to the current work.
4. Report the audit.
   - Give the revision, findings, fixes, roster changes and check status.
   - Give the clock time, and for a late audit the scheduled time and reason.

Push a revision only after an audit has read every commit in it and its validation results.

## Continuing

A Claude Code subagent may stop mid-task, saying its context is nearly full and a fresh agent can continue from its notes. It can compact its context itself. Resume the same subagent with an explicit order to continue the task and never stop for context; a polite request to resume fails.
