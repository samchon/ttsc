//go:build !windows

package main

import (
  "errors"
  "io/fs"
  "os"
)

// artifactEntryRemoved recognizes a confirmed absent cache entry.
//
// @evidence contracts/common.md#principled-implementation The original rooted operation reports absence through the filesystem sentinel.
// @evidence contracts/common.md#clear-and-simple-design Uses the same decision boundary as the Windows implementation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Unrelated errors cannot establish absence.
// @evidence contracts/common.md#meaningful-documentation The caller supplies the original operation error. No new filesystem operation runs.
// @evidence contracts/portability.md#os-neutral-implementation Go maps native absence to the io/fs sentinel.
// @evidence contracts/performance.md#efficient-algorithms One error chain is inspected.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Only the current operation's result is valid.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Error classification acquires no resources.
func artifactEntryRemoved(_ *os.Root, _ *os.File, _ string, err error) bool {
  return errors.Is(err, fs.ErrNotExist)
}
