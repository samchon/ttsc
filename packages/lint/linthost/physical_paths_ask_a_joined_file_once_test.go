package linthost

import (
  "path/filepath"
  "testing"
)

// TestPhysicalPathsAskAJoinedFileOnce verifies that a file newer than the
// listing of its directory costs one question when an import reaches it, and
// none after later edits of other files.
//
// Such a file kept an answer of its own that named itself. A link in a loop does
// so too, so every later report asked each joined file again.
//
//  1. Prepare one source, then create two files beside it.
//  2. Resolve both, and require one question and one listing for the two.
//  3. Report an edit of the source, and require one question about it alone.
//
// @evidence contracts/testing.md#behavioral-verification The index answers files of a temporary directory and follows a report about one of them.
// @evidence contracts/testing.md#independent-expectations The counts follow from two new files in one directory and one edited name.
// @evidence contracts/testing.md#distinguishing-cases The first joined file, the second one beside it and the prepared source separate what each question may cost.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls over one temporary directory.
func TestPhysicalPathsAskAJoinedFileOnce(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  source, first, second := filepath.Join(root, "source.ts"), filepath.Join(root, "first.ts"), filepath.Join(root, "second.ts")
  writeFile(t, source, "export {};\n")
  index := newPhysicalPaths()
  index.prepare([]string{source}, 1)

  work := index.work
  writeFile(t, first, "export {};\n")
  writeFile(t, second, "export {};\n")
  for _, joined := range []string{first, second} {
    if got := index.resolve(joined); got != joined {
      t.Fatalf("%s resolved to %s", joined, got)
    }
  }
  work.files++
  work.listings++
  if index.work != work {
    t.Fatalf("two joined files took the path questions %+v, want %+v", index.work, work)
  }

  moved := index.follow(true, []string{source})
  index.current()
  work.files++
  if moved || index.work != work {
    t.Fatalf("an edit beside them moved = %t after the path questions %+v, want false and %+v", moved, index.work, work)
  }
}
