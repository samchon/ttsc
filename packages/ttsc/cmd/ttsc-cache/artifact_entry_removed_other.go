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

// artifactEntryDeletePending reports false: an exclusive create here fails
// with ErrExist over any remaining name, never with a permission error that
// waiting could clear.
func artifactEntryDeletePending(_ *os.Root, _ string, _ error) bool {
  return false
}
