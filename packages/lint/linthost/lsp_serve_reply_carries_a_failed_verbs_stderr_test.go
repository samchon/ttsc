package linthost

import (
  "bytes"
  "strings"
  "testing"
)

// TestLSPServeReplyCarriesAFailedVerbsStderr verifies a failed resident request
// replies with the text the one-shot verb would have written to stderr.
//
// The resident daemon answered a failed lsp-execute-command with its exit code
// alone, so an editor reported "exit 2" where the one-shot verb reported why,
// such as a missing URI argument.
//
//  1. Send lsp-execute-command with no arguments, then an unknown verb.
//  2. Assert each reply carries only its own request's stderr text, which the
//     daemon's stderr also receives.
//  3. Send a static verb and assert its successful reply carries no error.
//  4. Write past the reply limit and assert the text is cut and marked.
//
// @evidence contracts/testing.md#behavioral-verification The in-process serve handler answers real request lines; the decoded replies and the daemon's stderr are the observed behavior.
// @evidence contracts/testing.md#independent-expectations The missing-argument and unknown-verb texts are the one-shot verbs' own stderr lines, written literally here; the limit comes from the reply contract.
// @evidence contracts/testing.md#distinguishing-cases A failed reply without text, a reply that repeats an earlier request's text, a success that carries text and an unbounded or unmarked overflow each fail a distinct assertion. Unrepaired, the first reply carried no error text.
// @evidence contracts/testing.md#execution-ownership The test drives handleServeLSPLine in process with a buffer for the daemon's stderr; no process starts.
func TestLSPServeReplyCarriesAFailedVerbsStderr(t *testing.T) {
  installResidentEditor(t)
  var daemon bytes.Buffer
  base := &lspCommandOptions{cwd: t.TempDir(), stderr: &daemon}

  missing := sendEditorRequest(t, base, serveLSPRequest{
    Verb:          "lsp-execute-command",
    Command:       commandLintFixAll,
    ArgumentsJSON: "[]",
  })
  if missing.Code != 2 || missing.Error != "@ttsc/lint lsp-execute-command: missing URI argument" {
    t.Fatalf("missing argument reply = %d %q", missing.Code, missing.Error)
  }
  unknown := sendEditorRequest(t, base, serveLSPRequest{Verb: "lsp-unknown"})
  if unknown.Code != 2 || unknown.Error != `@ttsc/lint lsp-serve: unknown verb "lsp-unknown"` {
    t.Fatalf("unknown verb reply = %d %q", unknown.Code, unknown.Error)
  }
  if logged := daemon.String(); !strings.Contains(logged, "missing URI argument") || !strings.Contains(logged, "unknown verb") {
    t.Fatalf("the daemon's stderr lost a request's text: %q", logged)
  }

  ids := sendEditorRequest(t, base, serveLSPRequest{Verb: "lsp-command-ids"})
  if ids.Code != 0 || ids.Error != "" || len(ids.Result) == 0 {
    t.Fatalf("static verb reply = %d %q %s", ids.Code, ids.Error, ids.Result)
  }

  overflow := &serveRequestStderr{}
  overflow.Write([]byte(strings.Repeat("x", serveErrorLimit-1)))
  if n, err := overflow.Write([]byte("yz")); n != 2 || err != nil {
    t.Fatalf("an overflowing write must report itself consumed: %d %v", n, err)
  }
  if message := overflow.message(); message != strings.Repeat("x", serveErrorLimit-1)+"y (stderr truncated)" {
    t.Fatalf("overflow message has %d bytes, ending %q", len(message), message[max(len(message)-24, 0):])
  }
}
