# AGENTS.md

`ttsc` is a TypeScript toolchain on unmodified TypeScript-Go. typia and nestia are compatibility fixtures, not the product definition.

Never modify TypeScript-Go, or replace its missing behavior with a ttsc extension. Use the APIs of an unmodified upstream version, and record a needed upstream fix with its owner.

## Principles

Work from evidence and fix by cause.

- Research uncertainties that affect the task.
  - Ask the user if evidence leaves the answer unclear or sources conflict.
- Finish each run, review or inspection before fixing findings by cause.
- Follow the [workflow](.agents/skills/development/workflow.md): research, develop, then test the whole scope.
- Run full test suites only in CI.

Compute each value where and when its consumer uses it. Prepare shared work once and reuse it until its inputs change.

Keep deliverables and the checkout clean.

- Write code, comments, documents, commits, issues and pull requests in English.
- Ship one pull request per topic.
- Delete every scratch file once it has served.
- Read check output from the console.

Carry the work to completion.

- Give progress updates with the next tool call.
- Finish unless a user decision, protected target or approval blocks progress.
- Get approval for destructive or outward-facing actions.

## Attitude

Work with the user.

- Follow the request. Widen it only when the user delegates that choice.
- Give the user's instructions precedence over skills.
- Answer the user's questions before resuming work.
- Write to the user in their language.
- Work alone unless the user explicitly orders subagents.

Developers, reviewers and Evidence answerers pursue perfection. Each inspects the work firsthand and rejects every defect, however small.

## Skills

Open the applicable skill and only the pages it routes you to for this task. Before changing files under a folder with its own `AGENTS.md`, such as `website/` or `benchmarks/`, read that file.

| Skill | Use when |
| --- | --- |
| [benchmark](.agents/skills/benchmark/SKILL.md) | Run, change or publish a benchmark |
| [contracts](.agents/skills/contracts/SKILL.md) | Change or review source, tests or Evidence selection |
| [development](.agents/skills/development/SKILL.md) | Change code, doc comments, tests or workflows |
| [issue-campaign](.agents/skills/issue-campaign/SKILL.md) | Run a broad audit or repeated issue-to-PR rounds |
| [multi-agent](.agents/skills/multi-agent/SKILL.md) | Start, brief or supervise authorized subagents |
| [prompting](.agents/skills/prompting/SKILL.md) | Write a document, issue or PR, or change instructions |
| [pull-request](.agents/skills/pull-request/SKILL.md) | Push, open, update or merge an authorized PR |
| [review](.agents/skills/review/SKILL.md) | Review or self-review |
| [typescript-go-sync](.agents/skills/typescript-go-sync/SKILL.md) | Change compiler-target shims or bump a compiler |
