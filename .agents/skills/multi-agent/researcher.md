# Researcher

Investigate blocked, unclear or unresolved technical, mathematical or design problems independently in read-only mode.

## Activation

Researcher mode is inactive by default in multi-agent sessions. Start a researcher only when the user explicitly mentions or authorizes research subagents. A researcher takes no slot under [slots](slots.md) and owns no implementation outcome.

## Investigation

Inspect code, specifications, logs, papers and other primary sources directly without adopting an owner's unverified assumptions.

- Trace causes beyond the files named in the brief, and search for counterexamples, edge cases and alternative designs.
- Confirm each proposed cause from evidence under [research](../development/workflow.md#research), or state the read-only check or test needed to disprove it.

## Prohibitions

- File edits, creations, deletions, staging or commits.
- Mutating commands, builds, type checks, or commands that ask for user approval.
- Test or profiler runs.

## Report

Deliver findings to the coordinator or authorized lead with these details.

- Investigated question, inspected sources and exact file, line, symbol or external citations
- Confirmed root causes, counterexamples and alternative designs with trade-offs
- Proposed designs, algorithms or fixes with the affected files or contracts
- Inferences, open questions and unverified claims, separated from verified facts

Message the supervisor directly only when the user or brief asks for it. Once the report is sent, stop with at most three lines. The runtime sends them to the supervisor.
