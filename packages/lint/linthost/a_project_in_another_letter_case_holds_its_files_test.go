package linthost

import (
  "errors"
  "io/fs"
  "os"
  "path/filepath"
  "testing"
)

// TestAProjectInAnotherLetterCaseHoldsItsFiles verifies which documents an
// editor command takes for documents of the project.
//
// The answer once followed the letter case of the operating system, so a folder
// that ignores it outside of Windows did not hold its own files (#4037).
//
//  1. Ask for the project itself, for documents below and beside it, and for
//     names that only begin like it or like a step to the parent.
//  2. Ask through another letter case of the project. Where the disk tells the
//     two names apart, give that name a folder of its own, and then a link to
//     the project.
//
// @evidence contracts/testing.md#behavioral-verification The function that guards every edit of a command answers for real folders and unsaved documents.
// @evidence contracts/testing.md#independent-expectations The names below the project are authored, and creating the second folder shows whether the disk tells the names apart.
// @evidence contracts/testing.md#distinguishing-cases A folder of its own and a link to the project have one spelling and opposite answers. A folder `..x` lies inside, and a sibling with a longer name does not.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one temporary directory, without a Program.
func TestAProjectInAnotherLetterCaseHoldsItsFiles(t *testing.T) {
  parent := realProjectPath(t.TempDir())
  project := filepath.Join(parent, "project")
  if err := os.Mkdir(project, 0o755); err != nil {
    t.Fatal(err)
  }
  document := filepath.Join("src", "unsaved.ts")
  asks := func(name, file, want string) {
    t.Helper()
    if got, inside := projectRelativePath(project, file); got != want || inside != (want != "") {
      t.Errorf("%s: %q, %v; want %q", name, got, inside, want)
    }
  }
  asks("the project", project, "")
  asks("a document", filepath.Join(project, document), document)
  asks("a folder with two dots", filepath.Join(project, "..x", "main.ts"), filepath.Join("..x", "main.ts"))
  asks("a document beside the project", filepath.Join(parent, "main.ts"), "")
  asks("a sibling with a longer name", filepath.Join(parent, "projects", "main.ts"), "")

  other := filepath.Join(parent, "PROJECT")
  if err := os.Mkdir(other, 0o755); errors.Is(err, fs.ErrExist) {
    asks("another letter case of the project", filepath.Join(other, document), document)
    return
  } else if err != nil {
    t.Fatal(err)
  }
  asks("a folder of its own", filepath.Join(other, document), "")
  if err := os.Remove(other); err != nil {
    t.Fatal(err)
  }
  asks("a missing folder", filepath.Join(other, document), "")
  if err := os.Symlink(project, other); err != nil {
    t.Fatal(err)
  }
  asks("a link to the project", filepath.Join(other, document), document)
}
