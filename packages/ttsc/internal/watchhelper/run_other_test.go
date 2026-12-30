//go:build !linux && !windows

package watchhelper

import (
  "bytes"
  "strings"
  "testing"
)

// TestRunUnsupportedPlatformReturnsUsageCode verifies that watchhelper exits
// with status 2 and an explicit diagnostic on platforms other than Linux and
// Windows (such as macOS, which uses FSEvents instead).
//
//  1. Call Run with empty stdin on a non-Linux/non-Windows build.
//  2. Require status 2 and the platform-support message on stderr.
//
// @evidence contracts/testing.md#behavioral-verification Exercises Run directly against run_other.go and checks exit status and stderr text.
// @evidence contracts/testing.md#independent-expectations Expected status 2 and platform message follow run_other.go's documented contract.
// @evidence contracts/testing.md#distinguishing-cases Covers the non-Linux/non-Windows refusal branch complementing the Linux and Windows watchhelper tests.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test with in-memory streams and zero child processes.
func TestRunUnsupportedPlatformReturnsUsageCode(t *testing.T) {
  var stdout, stderr bytes.Buffer
  if code := Run(strings.NewReader(""), &stdout, &stderr); code != 2 {
    t.Fatalf("unsupported platform Run returned %d (stderr=%q), want 2", code, stderr.String())
  }
  if !strings.Contains(stderr.String(), "only Linux and Windows are supported") {
    t.Fatalf("stderr %q did not name supported platforms", stderr.String())
  }
}
