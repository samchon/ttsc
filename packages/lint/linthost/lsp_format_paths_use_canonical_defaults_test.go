package linthost

import (
  "path/filepath"
  "testing"
)

// TestLSPFormatPathsUseDefaultsWithoutLintConfig guards the editor contract
// for projects that use formatting without configuring lint at all.
//
// Code-action discovery, disk execute-command and dirty-buffer formatting must
// all activate the same always-on formatter defaults. In particular, the LSP
// front doors must not fail just because lint.config.json is absent.
// TestFormatPolicySelectsRulesAndFiles owns the same policy of the command.
//
// @evidence contracts/testing.md#behavioral-verification Code-action discovery, disk execution and dirty-buffer execution all activate semicolon defaults without a lint configuration.
// @evidence contracts/testing.md#independent-expectations The authored const value = 1 semicolon text and exactly one format-document action independently constrain all three front doors.
// @evidence contracts/testing.md#distinguishing-cases Absent lint configuration contrasts with the rules-only configuration companion and prevents merely testing an explicit format block.
// @evidence contracts/testing.md#execution-ownership All three front doors call the native Go host in this unit process with a disposable project.
func TestLSPFormatPathsUseDefaultsWithoutLintConfig(t *testing.T) {
  source := "const value = 1\n"
  root := seedLintProject(t, source)

  assertLSPFormatPaths(t, root, source, "const value = 1;\n")
}

func assertLSPFormatPaths(t *testing.T, root string, source string, want string) {
  t.Helper()
  uri := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))

  actions := runLSPCodeActionsForTest(t, root, uri, `{"only":["source.format"]}`)
  if len(actions) != 1 {
    t.Fatalf("format actions = %#v, want exactly one", actions)
  }
  if got := actionCommandsForTest(actions); len(got) != 1 || got[0] != commandFormatDocument {
    t.Fatalf("format actions = %#v, want [%q]", got, commandFormatDocument)
  }
  if got := executeLSPCommandAppliedTextForTest(t, root, uri, commandFormatDocument, source); got != want {
    t.Fatalf("disk format text = %q, want %q", got, want)
  }
  if got := executeLSPFormatBufferAppliedTextForTest(t, root, uri, source, source); got != want {
    t.Fatalf("buffer format text = %q, want %q", got, want)
  }
}
