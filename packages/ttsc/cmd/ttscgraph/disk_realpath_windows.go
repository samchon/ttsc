//go:build windows

package main

import "github.com/samchon/ttsc/packages/ttsc/driver/finalpath"

// diskRealpath asks the opened object for its final path. filepath.EvalSymlinks
// can leave a readable file below a directory junction unresolved on Windows,
// which would erase the physical identity this state exists to retain.
func diskRealpath(path string) string {
  resolved, err := finalpath.Of(extendedPath(path))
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
