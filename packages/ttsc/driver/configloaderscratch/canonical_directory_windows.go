//go:build windows

package configloaderscratch

import (
  "github.com/samchon/ttsc/packages/ttsc/driver/finalpath"
  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// canonicalDirectory returns the opened directory's final filesystem path,
// including through NTFS junction ancestors that EvalSymlinks can leave intact.
// A mapped drive keeps its letter, or no base would share the config's volume
// (samchon/ttsc#3717).
func canonicalDirectory(path string) (string, error) {
  return finalpath.Of(path)
}

// containsDirectory compares Windows path spelling after final-path resolution.
// It opens neither folder, so it has no error to report.
func containsDirectory(base, child string) (bool, error) {
  _, inside := pathidentity.SystemRelative(base, child)
  return inside, nil
}
