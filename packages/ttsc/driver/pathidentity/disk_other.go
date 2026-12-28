//go:build !windows

package pathidentity

import "path/filepath"

func physicalPath(path string) (string, error) {
  return filepath.EvalSymlinks(path)
}

func plainPath(path string) string {
  return path
}
