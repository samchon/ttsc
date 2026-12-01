---
name: contracts
description: Defines the evidence checklists maintained declarations and tests answer.
---

# Contracts

Answer one checklist item per H2 in the declaration's doc comment. The `evidence.config.json` of each package and test suite selects the files, declaration kinds and checklists. `pnpm evidence` checks coverage.

| Checklist                     | Selected declarations                   |
| ----------------------------- | --------------------------------------- |
| [Common](common.md)           | Production declarations                 |
| [Portability](portability.md) | Filesystem, path and process boundaries |
| [Performance](performance.md) | Production operations, where selected   |
| [Testing](testing.md)         | Unit and E2E tests                      |
| [E2E](e2e.md)                 | E2E tests                               |

## Answering

1. Read the declaration and the dependencies the item asks about.
2. Answer every fact the item asks for from what the code does.
3. Fix gaps in the code and state any that remain.

Write `@evidence contracts/<file>.md#<anchor> <reason>` after a blank comment line. Use `@evidenceExclude` in the same format when a selected item does not apply. Exclude individual items only.

Update the answers in the same commit as the declaration.

## Selection

From a package, `pnpm exec evidence list` and `pnpm exec evidence inspect '<target>'` show what each selector reaches. An inactive claim means an unmatched selector, which may lack a diagnostic. `Coverage` counts checklist sections, not declarations.

Never narrow a selector or lower severity to pass the check. Exclude from selection only generated, copied or dependency material with verified provenance, and files the adapter cannot address. Answer for an unaddressable declaration on the nearest owner `inspect` shows, and review what no owner covers.

Enroll tests in the existing Evidence step of `build.yml`.

## Editing the checklists

Adding, renaming or removing an H2 requires an authorized migration of every tag that cites it.
