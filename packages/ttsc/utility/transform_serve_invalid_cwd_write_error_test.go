package utility

import (
  "bytes"
  "errors"
  "path/filepath"
  "strings"
  "testing"
)

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) {
  return 0, errors.New("broken stderr")
}

// TestTransformServeInvalidCwdWriteError verifies that transformServeState
// surfaces stderr write errors when reporting an invalid request working
// directory instead of swallowing the stream failure.
//
// 1. Construct a transformServeState anchored at a temporary directory.
// 2. Call answer with a missing request Cwd and a failing stderr writer.
// 3. Assert answer returns a write error wrapping the writer failure.
//
// @evidence contracts/testing.md#behavioral-verification Calls transformServeState.answer directly with a nonexistent request Cwd and a failing io.Writer for stderr.
// @evidence contracts/testing.md#independent-expectations Reporting an invalid working directory to a broken stderr stream must surface a write error rather than masking stream failure behind status 2.
// @evidence contracts/testing.md#distinguishing-cases Isolates the stderr write failure branch during invalid-cwd error reporting.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test owned by package utility using t.TempDir and an in-memory failing writer with no subprocesses.
func TestTransformServeInvalidCwdWriteError(t *testing.T) {
  dir := t.TempDir()
  state := &transformServeState{
    directory: dir,
    current:   dir,
  }
  var stdout bytes.Buffer
  err := state.answer(transformServeRequest{
    Nonce: "n1",
    Args:  []string{},
    Cwd:   filepath.Join(dir, "does-not-exist"),
  }, &stdout, failingWriter{})
  if err == nil || !strings.Contains(err.Error(), "write error") {
    t.Fatalf("answer() error = %v, want write error", err)
  }
}
