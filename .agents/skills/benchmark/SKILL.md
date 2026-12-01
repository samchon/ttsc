---
name: benchmark
description: Runs, changes and publishes the performance, graph and evidence benchmarks.
---

# Benchmark

| Read | For |
| --- | --- |
| [Performance](performance.md) | The performance harness and fixture branches |
| [Graph](graph.md) | The graph harness, prompts, comparators and traces |
| [Evidence campaign](evidence/campaign.md) | Launching and supervising an evidence campaign |
| [Cell integrity](evidence/integrity.md) | Judging a cell's edit and warning a cell |
| [Plain review](evidence/review.md) | A Plain cell's Review boundary |
| [Operator boundary](evidence/boundary.md) | Fixing a repository defect mid-campaign |
| [Recovery](evidence/recovery.md) | A stopped, hung or failed cell, or cancellation |
| [Aggregate](evidence/aggregate.md) | Publishing results and closing the cohort |

## Performance and graph runs

Measure the real product on the full workload, with each comparator set up as its own documentation prescribes. Never restrict an agent or skip input to improve a number. Inspect the raw report or trace behind a surprising result before explaining it.

Give each run its own temporary root, including `GOCACHE` and `GOTMPDIR`. Delete it afterwards unless `--keep-...` or the user says otherwise. Never clean a shared Go cache or temp directory.

Edit fixtures in their own repositories. Push a fixture branch only when its build, format and lint pass and it holds no generated benchmark input.

Update the sticky result comment only with [pull-request](../pull-request/SKILL.md) authority; otherwise put the table in the report.
