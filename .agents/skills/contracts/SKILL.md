---
name: contracts
description: Defines the evidence checklists maintained declarations and tests answer.
---

# Contracts

Answer one checklist item per H2 in the declaration's doc comment. A package's `evidence.config.json` selects the checklists, and `pnpm evidence` checks coverage.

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

`evidence.config.json` in each package and test suite selects the files and declaration kinds.

From a package, run `pnpm exec evidence list` or `pnpm exec evidence inspect '<target>'`. `Claims: 3/4 active` means a selector matched nothing, which may lack a diagnostic. `Coverage` counts checklist sections, not declarations.

Never narrow a selector or lower severity to pass the check. Exclude from selection only:

- Generated, copied or dependency material with verified provenance.
- Files the adapter cannot address.

Answer a declaration the adapter cannot address on the nearest owner that `list` and `inspect` show. Review what no owner covers, such as `packages/evidence/native`, a `declare module "@ttsc/lint"` augmentation, anonymous callbacks and dynamic registrations.

Enroll tests in the existing Evidence step of `build.yml`.

## Editing the checklists

Tens of thousands of tags cite these paths and H2s. Adding, renaming or removing an H2 requires an authorized migration of its Evidence references.
