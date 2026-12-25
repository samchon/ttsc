package linthost

import (
  "path/filepath"
  "testing"
)

// TestPhysicalPathsAskNothingAboutAStranger verifies that a report of a file the
// index holds no answer about leaves none behind.
//
// The index resolved every reported name of a known directory and kept the
// answer. A file outside the Program so stayed for good, and each later edit
// resolved it again.
//
//  1. Prepare one source, then create a file beside it and report that file.
//  2. Require no question about it and no answer of its own.
//  3. Report the source, and require one question.
//
// @evidence contracts/testing.md#behavioral-verification The index follows two reports over a temporary directory and answers its links after each.
// @evidence contracts/testing.md#independent-expectations The fixture prepares one source alone, so only a report of that source can move an answer.
// @evidence contracts/testing.md#distinguishing-cases A file the index was never asked about separates from the prepared source beside it.
// @evidence contracts/testing.md#execution-ownership In-process filesystem calls over one temporary directory.
func TestPhysicalPathsAskNothingAboutAStranger(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  source, stranger := filepath.Join(root, "source.ts"), filepath.Join(root, "stranger.ts")
  writeFile(t, source, "export {};\n")
  index := newPhysicalPaths()
  index.prepare([]string{source}, 1)
  index.current()

  writeFile(t, stranger, "export {};\n")
  for _, step := range []struct {
    named string
    files int
  }{
    {stranger, 0},
    {source, 1},
  } {
    index.follow(true, []string{step.named})
    index.current()
    if index.work.files != step.files || len(index.files) != 0 {
      t.Fatalf("a report of %s left %d file questions and the answers %v, want %d and none",
        step.named, index.work.files, index.files, step.files)
    }
  }
}
