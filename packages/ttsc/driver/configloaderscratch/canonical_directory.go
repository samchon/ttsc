package configloaderscratch

import (
  "os"
  "path/filepath"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// canonicalDirectory returns the directory's physical filesystem path through
// the shared pathidentity owner, resolving links, junctions and short names.
func canonicalDirectory(path string) (string, error) {
  return pathidentity.Physical(path)
}

// containsDirectory compares opened filesystem identities so case-only aliases,
// Windows per-directory case sensitivity and junctions are judged by real file
// identity rather than OS-level spelling assumptions.
func containsDirectory(base, child string) (bool, error) {
  baseInfo, err := os.Stat(base)
  if err != nil {
    return false, err
  }
  for current := filepath.Clean(child); ; current = filepath.Dir(current) {
    info, err := os.Stat(current)
    if err != nil {
      return false, err
    }
    if os.SameFile(baseInfo, info) {
      return true, nil
    }
    if parent := filepath.Dir(current); parent == current {
      return false, nil
    }
  }
}
