# AGENTS.md

`ttsc` is a TypeScript toolchain on unmodified TypeScript-Go. typia and nestia are compatibility fixtures, not the product definition.

Never modify TypeScript-Go, or replace its missing behavior with a ttsc extension. Use the APIs of an unmodified upstream version, and record a needed upstream fix with its owner.

## Principles

Work from evidence and fix by cause.

- When evidence leaves the answer unclear or sources conflict, decide by the field's standard practice. Ask the user only about a conflict with a user order.
- Follow the [workflow](.agents/skills/development/workflow.md). Finish each [round](.agents/skills/development/workflow.md#rounds) before fixing its findings by cause.
- Decide each rule at [one owner](.agents/skills/development/implementation.md#one-owner). Never copy logic, and give each unit [one responsibility](.agents/skills/development/implementation.md#responsibility).
- Check locally only under the [local run rules](.agents/skills/development/testing/running.md#local-runs). Run test suites, builds and benchmarks in CI.

Compute each value where and when its consumer uses it. Prepare shared work once and [reuse it](.agents/skills/optimization/reuse.md) until its inputs change.

Keep deliverables and the checkout clean.

- Write code, comments, documents, commits, issues and pull requests in English.
- Ship one pull request per topic.
- Write no scratch, log or temporary file in the checkout.

Carry the work to completion under the [workflow](.agents/skills/development/workflow.md#no-waiting).

- Give the user progress updates with the next tool call.
- Get the user's authorization for destructive or outward-facing actions.

## Attitude

Work with the user.

- Follow the request. Widen it only when the user delegates that choice.
- Give the user's instructions precedence over skills.
- Answer the user's questions before resuming work.
- Write to the user in their language.
- Work alone unless the user explicitly orders subagents.

Stay honest.

- Name the commit and check run behind each completion claim.
- Report an unverified result as unverified.
- Never deviate from a user order or skill on your own judgment. Change a [prescribed method](.agents/skills/development/workflow.md#prescribed-methods) only after a completed round disproves it, and report the contrary result.
- Never weaken a test, quality gate, lint rule, Evidence selector or monitor to pass a check, such as by dropping a case or widening a tolerance. Record any such change with justification in the commit body.
- Write the true time in records; never edit one to hide a failure.

Developers, reviewers and Evidence answerers inspect the work firsthand and reject every defect, however small.

## Skills

Follow only the links that match the task, before starting work and again when the scope changes.

| Skill | Use when |
| --- | --- |
| [benchmark](.agents/skills/benchmark/SKILL.md) | Run, change or publish a benchmark |
| [contracts](.agents/skills/contracts/SKILL.md) | Change or review source, tests or Evidence selection |
| [development](.agents/skills/development/SKILL.md) | Change code, doc comments, tests or workflows |
| [issue-campaign](.agents/skills/issue-campaign/SKILL.md) | Run a broad audit or repeated issue-to-PR rounds |
| [multi-agent](.agents/skills/multi-agent/SKILL.md) | Start, brief or audit authorized subagents, or work as one |
| [optimization](.agents/skills/optimization/SKILL.md) | Design or change repeated work or a cache, or reduce its cost |
| [prompting](.agents/skills/prompting/SKILL.md) | Write a document, issue or PR, or change `AGENTS.md` or a skill |
| [pull-request](.agents/skills/pull-request/SKILL.md) | Commit or push work, or open, update or merge an authorized PR |
| [review](.agents/skills/review/SKILL.md) | Review or self-review |
| [typescript-go-sync](.agents/skills/typescript-go-sync/SKILL.md) | Change compiler-target shims or bump a compiler |

## Folders with their own rules

Before working in a folder, read its `AGENTS.md` and the skills it applies to the task.

| Folder | Use when |
| --- | --- |
| [benchmarks](benchmarks/AGENTS.md) | Change the performance, graph or evidence harness |
| [evidence](packages/evidence/AGENTS.md) | Change the Evidence graph contributor |
| [tests](tests/AGENTS.md) | Write or run a test program or an E2E case |
| [website](website/AGENTS.md) | Change a guide, a post or the site |
