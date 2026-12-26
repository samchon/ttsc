//go:build !js || !wasm

package linthost

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestPhysicalPathsWithdrawEquivalentSpellings verifies that a reported
// spelling reaches the plain entry and every alias of its directory (#3231).
//
//  1. Prepare a batch of files under their original and linked parents.
//  2. Withdraw a different case spelling, then resolve the ordinary batch.
//  3. Drop an outstanding missing file and a whole alias from membership.
//
// @evidence contracts/testing.md#behavioral-verification The production index invalidates directory entries and resolves the files before publishing a path snapshot.
// @evidence contracts/testing.md#independent-expectations A literal miss cannot prove a differently cased file unchanged. Each ordinary answer applies to both paths of its parent.
// @evidence contracts/testing.md#distinguishing-cases A case variant and an unrelated sibling distinguish a precise withdrawal. A remaining physical parent must lose only the retired alias.
// @evidence contracts/testing.md#execution-ownership Native temporary directories and an in-process directory link provide all path questions.
func TestPhysicalPathsWithdrawEquivalentSpellings(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  dir, alias := filepath.Join(root, "src"), filepath.Join(root, "alias")
  var files, linked []string
  for i := range 64 {
    name := fmt.Sprintf("File%d.ts", i)
    files = append(files, filepath.Join(dir, name))
    linked = append(linked, filepath.Join(alias, name))
    writeFile(t, files[i], "export {};\n")
  }
  linkWorkspaceDirectory(t, alias, dir)
  t.Cleanup(func() { _ = os.Remove(alias) })
  index := newPhysicalPaths()
  index.prepare(append(files, linked...), 2)
  index.forget(filepath.Join(alias, "file0.ts"))
  for _, names := range [][]string{files, linked} {
    if _, known := index.known(names[0]); known {
      t.Error("kept a possible case alias")
    }
    if _, known := index.known(names[1]); !known {
      t.Error("withdrew an unrelated sibling")
    }
  }
  index.current()
  before := index.work.files
  if index.follow(true, files) || index.current().directory(alias) != dir {
    t.Fatal("ordinary edits moved the directory link")
  }
  if got := index.work.files - before; got != len(files) {
    t.Errorf("asked about %d files, want %d ordinary answers", got, len(files))
  }
  missing := filepath.Join(dir, "missing.ts")
  index.resolve(missing)
  index.forget(files[0])
  index.prepare(files[1:], 1)
  if links := index.current(); links != nil || len(index.files) != 0 || len(index.open) != 0 {
    t.Fatalf("departed answers survived: links=%v, files=%v, open=%v", links, index.files, index.open)
  }
}
