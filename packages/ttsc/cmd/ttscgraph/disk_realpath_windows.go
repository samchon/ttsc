//go:build windows

package main

import "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"

// diskRealpath asks the opened object for its final path through pathidentity.
func diskRealpath(path string) string {
  resolved, err := pathidentity.Physical(extendedPath(path))
  if err != nil {
    return ""
  }
  return resolved
}

// diskRealpathBelow is diskRealpath(path). The opened object answers for all
// directories in one call and spells every name as the disk does, which the
// path of its directory would not tell.
func diskRealpathBelow(path string, _ func(string) (string, error), _ func(string) string) string {
  return diskRealpath(path)
}
