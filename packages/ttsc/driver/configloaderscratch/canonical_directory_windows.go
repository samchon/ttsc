//go:build windows

package configloaderscratch

import (
  "path/filepath"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver/finalpath"
)

// canonicalDirectory returns the opened directory's final filesystem path,
// including through NTFS junction ancestors that EvalSymlinks can leave intact.
// A mapped drive keeps its letter, or no base would share the config's volume
// (samchon/ttsc#3717).
func canonicalDirectory(path string) (string, error) {
  return finalpath.Of(path)
}

// containsDirectory compares Windows path spelling after final-path resolution.
func containsDirectory(base, child string) (bool, error) {
  relative, err := filepath.Rel(base, child)
  if err != nil {
    return false, err
  }
  return relative == "." ||
    (relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) && !filepath.IsAbs(relative)), nil
}
