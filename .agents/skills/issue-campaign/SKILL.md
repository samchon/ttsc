---
name: issue-campaign
description: Runs discovery rounds and resolves their issues in one pull request per cycle.
---

# Issue campaign

Stay within the authorized phases and topic. For audits alone, publish and push nothing. Report necessary work beyond the topic immediately.

Finish when the latest baseline has no findings, every accepted issue is closed, the campaign's branches are deleted and its pull requests are closed.

## Discovery

Run inspection-only [review rounds](../review/SKILL.md#review-rules) over the full scope, including real workflows and related issues and pull requests. Check behavior against the documented API, its callers and the [contracts](../contracts/SKILL.md) even when tests pass. Check for duplicates before accepting findings.

For each accepted finding, search the whole scope for its cause, not only for its symptom. Accept all places of one cause as one issue.

Repeat on one baseline until a round accepts no findings. Accept no more that cycle, except a crash, a wrong result or a regression found while repairing. Restart discovery if the target branch changes.

When authorized, [publish](../pull-request/published-text.md) each accepted issue so a new agent can start from it alone. Include reproduction, root cause, affected and required behavior, acceptance cases with commands, and dependencies.

Drop an issue only as a duplicate, invalid, out of scope or externally blocked, and say so on the issue.

## Pull request

1. Implement every issue of the cycle in dependency order, with its tests.
2. With the first pushed commit, open a draft pull request whose body lists every cycle issue without closing keywords.
3. After each pushed commit, run an [individual self-review](../review/SKILL.md#individual-self-review). On the integrated head, run an [overall self-review](../review/SKILL.md#overall-self-review) while CI runs.
4. Fix the failed checks and review findings under the [workflow](../development/workflow.md#rounds), pre-existing failures included. Repeat on the new head.
5. Once one head passes every check and review, [merge](../pull-request/pull-requests.md#merging).
6. Confirm the [closed issues](../pull-request/published-text.md#closing-issues), delete the topic branch and start the next cycle.

## Handoff

When the user ends a campaign, hand off unfinished work and current checks.

1. Relay the end order to every subagent, which then [ends its work](../multi-agent/worker.md#final-report).
2. Publish one handoff issue locating code, tools and tests. Include the user's standing rules, baseline results and each open item in order with its verified cause, measurements excluding other causes and next action.
3. Comment on each open issue with its progress and the handoff.
4. State met and unmet criteria in the pull request body. Merge as the user directs.
