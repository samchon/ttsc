package lspserver

import (
  "errors"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/childprocess"
)

// TestANativeCommandKeepsItsAnswerOrNamesItsFailure verifies what the editor
// gets from a sidecar that ended.
//
// A sidecar can print without end. Its answer is read up to 4 MiB and its
// complaint up to 1 MiB, so a longer answer must be refused, because its
// beginning is no JSON, and a longer complaint must say that it was cut. A
// status always wins over the answer: the output of a failed program is no
// answer.
//
//  1. Give the two streams a content and the program an end.
//  2. Require the answer without the spaces around it, or the literal error.
//
// @evidence contracts/testing.md#behavioral-verification nativePluginCommandResult answers over the buffers that a sidecar's streams are copied into, and the bytes or the whole text of the error are compared.
// @evidence contracts/testing.md#independent-expectations The limits stand as the literals 4194304 and 1 MiB, and each error is written out.
// @evidence contracts/testing.md#distinguishing-cases A stream of exactly its limit is whole and one byte more is cut. A failed program has a complaint, a cut one, a blank one or none, and its long answer does not hide it.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. childprocess owns how a stream fills its buffer, and no program starts.
func TestANativeCommandKeepsItsAnswerOrNamesItsFailure(t *testing.T) {
  const megabyte = 1024 * 1024
  text := func(length int) string { return strings.Repeat("x", length) }
  failed := errors.New("exit status 7")
  const refused = "ttscserver: @ttsc/fake lsp-code-actions produced more than 4194304 bytes on stdout"
  const failure = "ttscserver: @ttsc/fake lsp-code-actions failed: "
  for _, row := range []struct {
    name           string
    stdout, stderr string
    end            error
    want, reason   string
  }{
    {name: "an answer between spaces", stdout: " \n[]\t", want: "[]"},
    {name: "no answer"},
    {name: "an answer of the whole limit", stdout: text(4 * megabyte), want: text(4 * megabyte)},
    {name: "one byte more", stdout: text(4*megabyte + 1), reason: refused},
    {name: "a much longer answer beside a complaint", stdout: text(6 * megabyte), stderr: "warning", reason: refused},
    {name: "a failure", stderr: " no config \n", end: failed, reason: failure + "no config"},
    {name: "a failure without a word", stderr: " \n", end: failed, reason: failure + "exit status 7"},
    {name: "a complaint of the whole limit", stderr: text(megabyte), end: failed, reason: failure + text(megabyte)},
    {name: "a longer complaint", stderr: text(megabyte) + "tail", end: failed, reason: failure + text(megabyte) + " (stderr truncated)"},
    {name: "a failure behind a long answer", stdout: text(6 * megabyte), end: failed, reason: failure + "exit status 7"},
  } {
    stdout := childprocess.Buffer{Limit: nativePluginCommandStdoutLimit}
    stderr := childprocess.Buffer{Limit: nativePluginCommandStderrLimit}
    _, _ = stdout.Write([]byte(row.stdout))
    _, _ = stderr.Write([]byte(row.stderr))
    body, err := nativePluginCommandResult(NativeLSPPluginEntry{Name: "@ttsc/fake"}, "lsp-code-actions", row.end, &stdout, &stderr)
    if string(body) != row.want {
      t.Errorf("%s: the answer has %d bytes, want %d", row.name, len(body), len(row.want))
    }
    reason := ""
    if err != nil {
      reason = err.Error()
    }
    if reason != row.reason {
      t.Errorf("%s: an error of %d bytes, %.120q, want %d bytes, %.120q", row.name, len(reason), reason, len(row.reason), row.reason)
    }
  }
}
