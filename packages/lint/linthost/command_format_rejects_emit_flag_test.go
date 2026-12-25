package linthost

import (
  "bytes"
  "testing"
)

// TestCommandFormatRejectsEmitFlag verifies that the format command refuses
// --emit before it looks for a project, so a caller that bypasses the launcher
// cannot make it write JavaScript.
//
//  1. Pass the flag alone, without a project.
//  2. Require exit code 2 and the documented refusal as the only output.
//
// @evidence contracts/testing.md#behavioral-verification The flag entry of the format command returns the status and the message.
// @evidence contracts/testing.md#independent-expectations Both are literals of the documented refusal.
// @evidence contracts/testing.md#distinguishing-cases A command that read the project first would report a missing config or tsconfig here instead.
// @evidence contracts/testing.md#execution-ownership The function returns from its arguments alone.
func TestCommandFormatRejectsEmitFlag(t *testing.T) {
  var stdout, stderr bytes.Buffer
  code := fixtureProcess.runFormatWithIO([]string{"--emit"}, &stdout, &stderr)
  if code != 2 || stdout.Len() != 0 || stderr.String() != "@ttsc/lint format: --emit is not supported\n" {
    t.Fatalf("code=%d stdout=%q stderr=%q", code, stdout.String(), stderr.String())
  }
}
