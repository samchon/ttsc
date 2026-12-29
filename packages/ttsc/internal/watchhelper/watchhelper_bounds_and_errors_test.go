//go:build linux || windows

package watchhelper

import (
  "bytes"
  "errors"
  "strings"
  "testing"
)

type errReader struct {
  err error
}

func (r errReader) Read([]byte) (int, error) {
  return 0, r.err
}

// TestRunReportsStdinScannerFailure verifies that watchhelper exits non-zero
// and writes diagnostics to stderr when stdin fails instead of silently
// treating the read error as clean EOF.
//
//  1. Pass an io.Reader that returns a concrete I/O error.
//  2. Require Run to return status 1 and report the error on stderr.
//
// @evidence contracts/testing.md#behavioral-verification Exercises Run directly with a failing stdin reader and inspects exit status and stderr output.
// @evidence contracts/testing.md#independent-expectations A stdin scanner failure must produce non-zero status 1 and include the underlying error text rather than returning 0.
// @evidence contracts/testing.md#distinguishing-cases Contrasts clean empty EOF (status 0) against an explicit read failure (status 1).
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test with in-memory readers and buffers, no child processes.
func TestRunReportsStdinScannerFailure(t *testing.T) {
  var stdout, stderr bytes.Buffer
  if code := Run(strings.NewReader(""), &stdout, &stderr); code != 0 {
    t.Fatalf("clean EOF returned %d (stderr=%q), want 0", code, stderr.String())
  }

  stdout.Reset()
  stderr.Reset()
  boom := errors.New("broken stdin pipe")
  code := Run(errReader{err: boom}, &stdout, &stderr)
  if code != 1 {
    t.Fatalf("failing stdin returned %d, want 1", code)
  }
  if !strings.Contains(stderr.String(), boom.Error()) {
    t.Fatalf("stderr %q did not include %q", stderr.String(), boom.Error())
  }
}
