package linthost

import (
  "os"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// createWindowsJunction makes link a directory junction to target. A junction
// needs no privilege, while a symbolic link does.
func createWindowsJunction(link, target string) error {
  return windowsjunction.Create(link, target)
}

// linkDirectory makes link name the directory target, both absolute. A Windows
// account may lack the privilege for a symbolic link, and a junction needs none.
// So no case has to be left out.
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
