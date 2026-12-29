//go:build linux

package watchhelper

import (
  "path/filepath"
  "testing"
)

// A directory that cannot be watched is answered with an error.
//
// @evidence contracts/testing.md#behavioral-verification Adding a path that does not exist answers with an error and no ready reply.
// @evidence contracts/testing.md#independent-expectations A missing temporary subdirectory cannot be watched by the kernel, so the error reply is the contract.
// @evidence contracts/testing.md#distinguishing-cases A missing directory contrasts with the watchable directories of sibling tests.
// @evidence contracts/testing.md#execution-ownership TestAddReportsAnUnwatchableDirectory is a Go unit test built only on Linux: it runs the helper's Run in-process over pipes against a real inotify instance and a temporary directory, without starting a built binary.
func TestAddReportsAnUnwatchableDirectory(t *testing.T) {
  s := start(t)
  s.send(Request{Op: "add", ID: 1, Path: filepath.Join(t.TempDir(), "missing")})
  lines := s.until(func(r Response) bool { return r.ID == 1 })
  if last := lines[len(lines)-1]; last.Error == "" || last.Ready {
    t.Fatalf("missing directory: %+v", last)
  }
}
