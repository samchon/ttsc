# Pull requests

A request to open a pull request includes committing and pushing its changes. Leave version bumps, tags and releases to the maintainer.

## Opening

In the main checkout, branch `<type>/<scope>` from the target, `master` unless the user specifies otherwise. Open against that target. The title `<type>(<scope>): <imperative lowercase subject>` becomes the squash subject.

State in the opening body the intent, scope, deferred work, local verification, reproduction steps and skipped checks, workflows and steps.

## Updating

Record later fixes and each [self-review](../review/SKILL.md) round in a `COMMENT` review, with findings attached to the lines they concern.

Prepare and commit the next batch locally while workflows run. A push cancels them. Push only when all conditions hold.

- All workflows on the remote head have finished and their full logs have been reviewed, unless the user orders immediate pushes of verified batches during earlier CI runs.
- The [local checks](../development/testing/running.md#local-runs) pass for every package the range changes.
- Every commit in the range has been read and [resolves at HEAD](commits.md#check-before-committing).

Check the remote head's SHA and its runs in the same command as `git push <remote> <sha>:refs/heads/<branch>`.

File out-of-scope defects or optimizations as follow-up issues with verified cause and measurements, unless the user orders them into the same pull request. Reference them in the pull request.

## Merging

1. Run `pnpm format` and commit what it changes.
2. Verify the required checks on the pull request's exact head. `nestia.yml` is not a required check.
3. In an issue campaign, complete an [overall self-review](../review/SKILL.md#overall-self-review) on that head.
4. Squash-merge the pull request. Honor branch protection and report any block.
5. Check out the target branch and run `git pull --ff-only`.
