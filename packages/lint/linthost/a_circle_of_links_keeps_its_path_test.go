//go:build !windows

package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestACircleOfLinksKeepsItsPath verifies that a path below links that lead to
// each other is its own physical path.
//
// Resolving a path follows links until none is left. In a circle there is always
// one more, and an answer from the middle of it would depend on where the search
// gave up, so two names of one file would no longer agree.
//
//  1. Link one directory to itself, and three to each other.
//  2. Resolve every link and a file below it.
//  3. Resolve a file below a plain link, which has a target.
//
// @evidence contracts/testing.md#behavioral-verification The production function resolves authored links of the file system.
// @evidence contracts/testing.md#independent-expectations A circle has no target, so the only stable answer is the path itself. The plain link names its target.
// @evidence contracts/testing.md#distinguishing-cases A link to itself ends at its own name, and three links do not after a bounded number of steps. A resolver that followed nothing fails at the plain link.
// @evidence contracts/testing.md#execution-ownership One temporary directory. Windows makes such links only with a privilege, so the unit runs elsewhere.
func TestACircleOfLinksKeepsItsPath(t *testing.T) {
  root := realProjectPath(t.TempDir())
  target := filepath.Join(root, "target")
  if err := os.Mkdir(target, 0o755); err != nil {
    t.Fatal(err)
  }
  for name, next := range map[string]string{"self": "self", "a": "b", "b": "c", "c": "a", "plain": "target"} {
    if err := os.Symlink(next, filepath.Join(root, name)); err != nil {
      t.Fatal(err)
    }
  }
  for _, name := range []string{"self", "a", "b", "c"} {
    link := filepath.Join(root, name)
    for _, path := range []string{link, filepath.Join(link, "main.ts")} {
      if got := realProjectPath(path); got != path {
        t.Errorf("%s resolves to %s, want itself", path, got)
      }
    }
  }
  if got, want := realProjectPath(filepath.Join(root, "plain", "main.ts")), filepath.Join(target, "main.ts"); got != want {
    t.Errorf("a file below a link with a target resolves to %s, want %s", got, want)
  }
}
