//go:build !windows

package main

import (
  "errors"
  "path/filepath"
  "syscall"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// diskRealpath resolves physical identity using the shared pathidentity owner. An empty
// result records unavailable identity rather than substituting the lexical path.
func diskRealpath(path string) string {
  resolved, err := pathidentity.Physical(path)
  if err != nil {
    return ""
  }
  if absolute, err := filepath.Abs(resolved); err == nil {
    resolved = absolute
  }
  return filepath.Clean(resolved)
}

// diskRealpathBelow is diskRealpath(path) for a caller that knows the physical
// path of a directory. EvalSymlinks asks about every component of a path, and
// what is no link itself lies in its directory's place under its own name.
//
// EINVAL is the answer for an existing object that is no link. Everything else,
// and a path whose directory is not the one it spells, is resolved whole.
func diskRealpathBelow(path string, readlink func(string) (string, error), directory func(string) string) string {
  parent := filepath.Dir(path)
  if parent != path && filepath.Clean(path) == path {
    if _, err := readlink(path); errors.Is(err, syscall.EINVAL) {
      if resolved := directory(parent); resolved != "" {
        return filepath.Join(resolved, filepath.Base(path))
      }
    }
  }
  return diskRealpath(path)
}
