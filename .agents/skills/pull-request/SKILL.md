---
name: pull-request
description: Opens, updates and merges ttsc pull requests when authorized.
---

# Pull request

Use this workflow when the user or a delivery mandate authorizes the action. A request to open a pull request includes committing and pushing its changes. Leave version bumps, tags and releases to the maintainer.

## Opening a pull request

Create a `<type>/<scope>` branch from `master` in the current checkout and stage only paths you own. Commit as `<type>(<scope>): <imperative lowercase subject>`. Push the branch and open the pull request against `master`.

### Body

State the intent, scope, deferred work, local verification and skipped checks in the opening body.

Write pull requests, issues and comments under the [writing rules](../prompting/documentation.md). Save each text as UTF-8, pass the file with `--body-file` and read back the published text.

## Updating a pull request

Record later fixes and each [self-review](../review/SKILL.md) round in a `COMMENT` review, with findings attached to the lines they concern.

While the current head's checks run, prepare and commit the next batch locally. A push cancels running checks, so push only after they finish and you have reviewed their full logs.

## Merging

Before squash-merging:

- run `pnpm format`;
- when CI is monitored, confirm the required checks passed on the exact head;
  - `nestia.yml` is not a required check;
- in an issue campaign, complete an [overall self-review](../review/SKILL.md#overall-self-review) on that head.

Honor branch protection and report any block. After a merge, check out `master` and run `git pull --ff-only`.
