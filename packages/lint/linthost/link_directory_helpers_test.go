package linthost

import (
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// createWindowsJunction makes link a directory junction to target. A junction
// needs no privilege, while a symbolic link does.
func createWindowsJunction(link, target string) error {
  return windowsjunction.Create(link, target)
}

// linkWorkspaceDirectory makes link name the directory target, both absolute, as
// a package manager does: a junction on every Windows account, in a folder that
// it creates. Its names stand in the other order than those of linkDirectory.
func linkWorkspaceDirectory(t *testing.T, link string, target string) {
  t.Helper()
  if err := os.MkdirAll(filepath.Dir(link), 0o755); err != nil {
    t.Fatal(err)
  }
  if runtime.GOOS == "windows" {
    if err := createWindowsJunction(link, target); err != nil {
      t.Fatalf("create junction %s -> %s: %v", link, target, err)
    }
    return
  }
  if err := os.Symlink(target, link); err != nil {
    t.Fatalf("create symlink %s -> %s: %v", link, target, err)
  }
}

// linkDirectory makes link name the directory target, both absolute, by a
// symbolic link where the account may create one. A Windows account may lack the
// privilege, and a junction needs none. So no case has to be left out.
func linkDirectory(t *testing.T, target, link string) {
  t.Helper()
  err := os.Symlink(target, link)
  if err != nil && runtime.GOOS == "windows" {
    err = createWindowsJunction(link, target)
  }
  if err != nil {
    t.Fatalf("link %s to %s: %v", link, target, err)
  }
}

// linkFile makes link name the file target. Nothing stands in for a symbolic
// link to a file, so an account that may not create one fails the case instead
// of leaving it out.
func linkFile(t *testing.T, target, link string) {
  t.Helper()
  if err := os.Symlink(target, link); err != nil {
    t.Fatal(err)
  }
}
