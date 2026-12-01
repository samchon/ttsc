---
name: benchmark
description: Runs, changes and publishes the performance, graph and evidence benchmarks.
---

# Benchmark

| Read | For |
| --- | --- |
| [Performance](performance.md) | Performance runs and fixtures |
| [Graph](graph.md) | Graph runs, prompts and graph changes |
| [Evidence campaign](evidence/campaign.md) | Launching and supervising a campaign |
| [Edits](evidence/edits.md) | Judging a cell's edit or your own |
| [Plain review](evidence/review.md) | A Plain cell's Review verdict |
| [Recovery](evidence/recovery.md) | A stopped, hung or failed cell, or cancellation |
| [Aggregate](evidence/aggregate.md) | Publishing results and closing a cohort |

## Performance and graph runs

Measure the real product on the full workload, with each comparator set up as its documentation prescribes. Never restrict an agent or skip input to improve a number. Explain a surprising result only from its raw report or trace.

Give each run its own temporary root, including `GOCACHE` and `GOTMPDIR`, and delete it afterwards unless the user or `--keep-...` says otherwise. Never clean a shared Go cache or temp directory.

Edit fixtures in their own repositories. Push a fixture branch only when its build, format and lint pass and it holds no generated benchmark input.

Update the sticky result comment only with [pull-request](../pull-request/SKILL.md) authority; otherwise put the table in the report.
