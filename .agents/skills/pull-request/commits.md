# Commits

Use the main checkout on the user's or brief's specified branch or the pull request branch. Never create git worktrees, per-agent branches or checkout copies.

Commit only owned paths with one `git commit --only` command that names them. Register new files first with `git add --intent-to-add -- <path>`. Name only methods the committed code follows.

Write the subject as `<type>(<scope>): <imperative lowercase subject>`. Add a body only for these parts.

- What the change does and why, where the diff does not show it
- The failure each [regression test](../development/repair.md#verification) showed on the unrepaired code
- `Close #n: <exact issue title>` for each issue the commit resolves, or `Part of #n: <exact issue title>`

Add no agent trailer or signature. When reverting a fix, remove its closing line so the squash cannot close the issue.

Never amend commits, stage other changes, wrap git in script blocks or write refs with plumbing such as `commit-tree` or `update-ref`. Record incorrect commit messages as open items in the pull request body without rewriting them.

Read git state without locks, as in `git --no-optional-locks status`. Never stop git commands that may write the index. Retry blocked commits when `index.lock` clears. Never delete it.

## Check before committing

Verify the commit resolves at HEAD. Every file it imports must be committed and no committed file may import a module it deletes. Report dependencies on another owner's uncommitted changes to the coordinator and mark the commit unverified until those changes are committed.
