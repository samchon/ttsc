package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestPhysicalPathsForgetLinksToTheReportedFile verifies that a report of one
// file also withdraws the answers of the links that lead to it.
//
// The index forgot the reported name alone, so a link to that file kept the path
// the file had before it became a link itself.
//
//  1. Report an edited file, and require it to be resolved once and then to
//     answer like the files nobody named.
//  2. Resolve a link to a file of another directory, and a link to that link.
//  3. Turn the file into a link and report only the file.
//
// @evidence contracts/testing.md#behavioral-verification The index answers files and links of a temporary tree before and after the reported change.
// @evidence contracts/testing.md#independent-expectations The fixture chooses the target that every link leads to, and names one edited file.
// @evidence contracts/testing.md#distinguishing-cases An edited plain file, a direct link and a link through a link separate what a report costs from what it withdraws.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls; the cases that need a file link are left out where the system does not permit one.
func TestPhysicalPathsForgetLinksToTheReportedFile(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  direct, chained := filepath.Join(root, "src", "direct.ts"), filepath.Join(root, "src", "chained.ts")
  edited := filepath.Join(root, "src", "edited.ts")
  named, target := filepath.Join(root, "shared", "named.ts"), filepath.Join(root, "other", "target.ts")
  for _, path := range []string{edited, named, target} {
    writeFile(t, path, "export {};\n")
  }

  index := newPhysicalPaths()
  index.prepare([]string{edited, named}, 1)
  index.follow(true, []string{edited})
  for _, path := range []string{edited, named, edited} {
    if got := index.resolve(path); got != path {
      t.Fatalf("%s resolved to %s", path, got)
    }
  }
  if index.work.files != 1 || len(index.files) != 0 {
    t.Fatalf("an edited file was resolved %d times and left %d own answers, want 1 and 0", index.work.files, len(index.files))
  }

  link := func(path, target string) error {
    if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
      t.Fatal(err)
    }
    return os.Symlink(target, path)
  }
  if err := link(direct, named); err != nil {
    t.Logf("file links are not permitted here: %v", err)
    return
  }
  if err := link(chained, direct); err != nil {
    t.Fatal(err)
  }
  files := []string{direct, chained, named}
  require := func(want string) {
    t.Helper()
    index.prepare(files, 2)
    for _, path := range files {
      if got := index.resolve(path); got != want {
        t.Fatalf("%s resolved to %s, want %s", path, got, want)
      }
    }
  }
  index.follow(false, nil)
  require(named)
  if err := link(named, target); err != nil {
    t.Fatal(err)
  }
  index.follow(true, []string{named})
  require(target)
}
