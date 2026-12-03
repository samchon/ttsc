//go:build !windows

package main

import (
  "errors"
  "io/fs"
  "os"
)

// artifactEntryRemoved recognizes absence from the rooted operation's error.
// Inspecting its sentinel needs no second filesystem operation.
func artifactEntryRemoved(_ *os.Root, _ *os.File, _ string, err error) bool {
  return errors.Is(err, fs.ErrNotExist)
}
