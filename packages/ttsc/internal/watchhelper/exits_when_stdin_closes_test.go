//go:build linux

package watchhelper

import (
  "testing"
)

// The helper exits cleanly once its client closes stdin.
//
// @evidence contracts/testing.md#behavioral-verification Actual in-process Run returns code 0 and its session wrapper reports that result after the input pipe is closed. A built child-process exit, output-reader join and descendant shutdown are not exercised.
// @evidence contracts/testing.md#independent-expectations Exit code 0 is the documented clean-shutdown status.
// @evidence contracts/testing.md#distinguishing-cases A helper that kept running would hold the test until the limit of go test.
// @evidence contracts/testing.md#execution-ownership The Linux-only discoverable Go unit runs actual Run in a goroutine over owned input/output pipes and a real inotify instance. Closing the writer delivers EOF; the wrapper closes its output writer before reporting the return code. No temporary filesystem fixture, native child or built product host is started, and the output-reader goroutine's completion is not asserted.
func TestExitsWhenStdinCloses(t *testing.T) {
  s := start(t)
  s.stdin.Close()
  if code := <-s.exited; code != 0 {
    t.Fatalf("exit code %d", code)
  }
}
