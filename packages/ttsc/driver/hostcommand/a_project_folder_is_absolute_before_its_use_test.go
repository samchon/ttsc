package hostcommand

import (
  "errors"
  "os"
  "path/filepath"
  "testing"
)

// TestAProjectFolderIsAbsoluteBeforeItsUse verifies the folder that a native
// host takes for its project.
//
// A host that kept a relative --cwd could not relate the absolute names of its
// outputs to it and named them by absolute paths (samchon/ttsc#4006).
//
//  1. Give an absolute, a relative and an unclean folder and no folder.
//  2. Require the authored absolute folder, and that the reader of the process
//     folder is asked only without an option.
//  3. Fail that reader, and require its error and no folder.
//
// @evidence contracts/testing.md#behavioral-verification The function that the native hosts call answers for each option.
// @evidence contracts/testing.md#independent-expectations Each folder is joined from the folder of the process or a temporary one and authored names.
// @evidence contracts/testing.md#distinguishing-cases An absolute option, a relative one, one with a parent step, a missing one and a failed reader differ in one point each.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. The reader is a value of the test, and no folder is changed or read.
func TestAProjectFolderIsAbsoluteBeforeItsUse(t *testing.T) {
  process, err := os.Getwd()
  if err != nil {
    t.Fatal(err)
  }
  root := t.TempDir()
  for _, row := range []struct {
    name, override, want string
    asked                bool
  }{
    {"absolute", filepath.Join(root, "project"), filepath.Join(root, "project"), false},
    {"relative", "project", filepath.Join(process, "project"), false},
    {"parent step", root + "/a/../b/", filepath.Join(root, "b"), false},
    {"none", "", filepath.Join(root, "current"), true},
  } {
    asked := false
    got, err := WorkingDirectory(row.override, func() (string, error) {
      asked = true
      return root + "/x/../current", nil
    })
    if err != nil || got != row.want || asked != row.asked {
      t.Errorf("%s: %q, asked %v, %v; want %q, %v", row.name, got, asked, err, row.want, row.asked)
    }
  }

  refused := errors.New("refused")
  if got, err := WorkingDirectory("", func() (string, error) { return root, refused }); got != "" || !errors.Is(err, refused) {
    t.Errorf("a failed reader: %q, %v", got, err)
  }
}
