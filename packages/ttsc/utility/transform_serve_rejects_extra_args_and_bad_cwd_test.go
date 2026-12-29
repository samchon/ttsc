package utility

import (
  "bytes"
  "errors"
  "path/filepath"
  "strings"
  "testing"
)

type failingUtilityWriter struct{}

func (failingUtilityWriter) Write([]byte) (int, error) {
  return 0, errors.New("broken stderr")
}

// TestTransformServeRejectsExtraArgsAndBadCwd verifies that runTransformServe
// rejects unexpected CLI arguments with exit status 2 and that
// transformServeState.answer returns a write error when stderr fails while
// reporting an invalid working directory.
//
//  1. Call runTransformServe with non-empty args and require status 2 and an
//     "unexpected arguments" message on stderr.
//  2. Call transformServeState.answer with a nonexistent request Cwd and a
//     failing errOut writer; require a wrapped "write error" return.
//
// @evidence contracts/testing.md#behavioral-verification Exercises runTransformServe and transformServeState.answer directly with authored arguments and a failing io.Writer.
// @evidence contracts/testing.md#independent-expectations Expected exit status 2, diagnostic message, and wrapped write error come directly from the transform-serve CLI and error-reporting contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes CLI argument rejection from broken stderr stream propagation on an invalid request working directory.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test using t.TempDir and in-memory writers with no subprocesses.
func TestTransformServeRejectsExtraArgsAndBadCwd(t *testing.T) {
  t.Parallel()
  var out, errOut bytes.Buffer
  status := runTransformServe(strings.NewReader(""), &out, &errOut, []string{"--unexpected"}, nil, nil, nil)
  if status != 2 || !strings.Contains(errOut.String(), "unexpected arguments") {
    t.Fatalf("unexpected args result: status=%d stderr=%q", status, errOut.String())
  }

  dir := t.TempDir()
  state := &transformServeState{directory: dir, current: dir}
  err := state.answer(transformServeRequest{
    Nonce: "n1",
    Args:  []string{},
    Cwd:   filepath.Join(dir, "missing-subdir"),
  }, &out, failingUtilityWriter{})
  if err == nil || !strings.Contains(err.Error(), "write error") {
    t.Fatalf("expected wrapped write error on broken stderr, got: %v", err)
  }
}
