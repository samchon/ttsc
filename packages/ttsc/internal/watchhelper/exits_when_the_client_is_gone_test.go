//go:build linux

package watchhelper

import (
  "io"
  "testing"
)

// TestExitsWhenTheClientIsGone verifies the end of a helper whose answers no one
// reads.
//
// A client that crashed closes the read side of the output and may leave the
// input open in a process that inherited it. The helper must not stay behind.
//
//  1. Close the reader of the output, ask for a sync and leave the input open.
//     Require status 0.
//
// @evidence contracts/testing.md#behavioral-verification Run returns while its input is still open.
// @evidence contracts/testing.md#independent-expectations Status 0 is the documented end without a client.
// @evidence contracts/testing.md#distinguishing-cases Only the output ends here, while the test for a closed stdin ends the input. A helper that ignored the failed write would hold the test until its limit.
// @evidence contracts/testing.md#execution-ownership The unit calls the real Run over owned pipes and a real inotify instance. The Linux run executes it.
func TestExitsWhenTheClientIsGone(t *testing.T) {
  stdin, requests := io.Pipe()
  defer requests.Close()
  answers, stdout := io.Pipe()
  _ = answers.Close()
  go func() { _, _ = io.WriteString(requests, "{\"op\":\"sync\",\"id\":1}\n") }()
  if code := Run(stdin, stdout, io.Discard); code != 0 {
    t.Errorf("exit code %d", code)
  }
}
