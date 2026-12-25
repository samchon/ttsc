package main

import (
  "errors"
  "strings"
  "testing"
)

// TestRunLSPReportsGetwdError pins the defensive Getwd error path. The
// host runs with an inherited working directory; if Getwd fails (e.g.
// the directory was removed mid-session) the launcher must surface a
// clean message and exit 2 instead of panicking inside tsgo.
//
// 1. Give the command a getwd that returns an error.
// 2. Run runLSP with --stdio (no explicit --cwd).
// 3. Assert exit 2 and a stderr message mentioning the working directory.
//
// @evidence contracts/testing.md#behavioral-verification runLSP without --cwd exits with status 2 and a 'could not resolve working directory' message when the working directory cannot be read.
// @evidence contracts/testing.md#independent-expectations Status 2 and the message fragment are literals from the command contract; the command's own getwd fails.
// @evidence contracts/testing.md#distinguishing-cases The explicit --cwd path avoids Getwd and is covered by sibling tests; this case is the implicit one.
// @evidence contracts/testing.md#execution-ownership TestRunLSPReportsGetwdError is a Go unit test in the cmd/ttscserver package: it calls runLSP in-process on a command with its own streams and no host, starting neither tsgo nor a product process.
func TestRunLSPReportsGetwdError(t *testing.T) {
  c, _, report := newCommand(nil)
  c.getwd = func() (string, error) { return "", errors.New("synthetic getwd failure") }
  if code := c.runLSP([]string{"--stdio"}); code != 2 {
    t.Fatalf("expected exit 2, got %d", code)
  }

  if !strings.Contains(report.String(), "could not resolve working directory") {
    t.Fatalf("expected getwd error message, got: %q", report.String())
  }
}
