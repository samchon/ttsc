# Published text

Follow the [writing rules](../prompting/documentation.md) for pull requests, issues and comments. Pass each text as UTF-8 through standard input to `--body-file -`. In PowerShell, set `$OutputEncoding` to UTF-8 without a byte order mark first. Read back the published text.

Keep these out of commits, issues, pull requests and comments.

- Paths, tools or pages outside the repository. State only the check result.
- Agent trailers and signatures.

## Closing issues

Let the squash merge close each resolved issue through the closing lines of its commits. Before merging, confirm in `git log origin/master..HEAD` that each named issue keeps its fix. Reopen any issue the merge closes without it, and any that regresses.

Comment on each resolved issue with its fix and, once released, the version. Keep umbrella trackers open while any child issue remains open.
