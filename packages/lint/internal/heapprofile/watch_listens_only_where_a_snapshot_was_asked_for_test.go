package heapprofile

import (
  "runtime"
  "testing"
)

// TestWatchListensOnlyWhereASnapshotWasAskedFor verifies which sessions listen
// for a request of a heap snapshot.
//
// A session that listened without being asked would take SIGUSR1, which ends the
// process otherwise.
//
//  1. Name a folder, or none, for several commands.
//  2. Compare whether a function to stop the listening comes back.
//
// @evidence contracts/testing.md#behavioral-verification The production function reads the real environment and answers for the system that runs the case.
// @evidence contracts/testing.md#independent-expectations Each row states its answer; every system but Linux never listens.
// @evidence contracts/testing.md#distinguishing-cases No folder, a relative one, no command, another command, and the one asked for.
// @evidence contracts/testing.md#execution-ownership One in-process unit that stops what it started.
func TestWatchListensOnlyWhereASnapshotWasAskedFor(t *testing.T) {
  dir := t.TempDir()
  for _, row := range []struct {
    name    string
    dir     string
    args    []string
    listens bool
  }{
    {"no folder", "", []string{"check-serve"}, false},
    {"a relative folder", "logs", []string{"check-serve"}, false},
    {"no command", dir, nil, false},
    {"another command", dir, []string{"check"}, false},
    {"a served session", dir, []string{"check-serve"}, runtime.GOOS == "linux"},
  } {
    t.Setenv("TTSC_LINT_WATCH_HEAP_DIR", row.dir)
    stop := Watch(row.args)
    if (stop != nil) != row.listens {
      t.Errorf("%s: listens = %v; want %v", row.name, stop != nil, row.listens)
    }
    if stop != nil {
      stop()
    }
  }
}
