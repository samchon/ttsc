//go:build !js

package main

import (
  "bytes"
  "strings"
  "testing"
)

// TestNativeEntryAnswersOneCommandLine verifies what `go run ./cmd/playground`
// prints and returns.
//
//  1. Pass a command line that names no plugin with a command.
//  2. Lint a project with a finding and transform a clean one.
//  3. Compare the status and the stream that holds the answer.
//
// @evidence contracts/testing.md#behavioral-verification The function behind the native main runs the registered plugins on projects on disk and writes to the streams it is given.
// @evidence contracts/testing.md#independent-expectations Status 2 and the usage text are what the entry documents; no-var forbids var declarations and typia replaces its call.
// @evidence contracts/testing.md#distinguishing-cases No argument, a plugin without a command and an unknown plugin against two plugins that answer, one of them on stderr with a failure and one on stdout with success.
// @evidence contracts/testing.md#execution-ownership A native unit; the plugins are libraries of the test process, and nothing is built or started.
func TestNativeEntryAnswersOneCommandLine(t *testing.T) {
  finding := project(t, "export var value = 1;\n", "")
  clean := project(t, "import typia from \"typia\";\nexport const is = typia.is<number>(1);\n", "")
  for _, row := range []struct {
    args   []string
    status func(int) bool
    stdout string
    stderr string
  }{
    {nil, refused, "", "pass `<plugin> <command> [args...]`"},
    {[]string{"typia"}, refused, "", "pass `<plugin> <command> [args...]`"},
    {[]string{"unknown", "check"}, refused, "", "pass `<plugin> <command> [args...]`"},
    {[]string{"@ttsc/lint", "check", "--cwd=" + finding, "--tsconfig=tsconfig.json"}, func(code int) bool { return code != 0 }, "", "no-var"},
    {[]string{"typia", "transform", "--cwd=" + clean}, func(code int) bool { return code == 0 }, `"src/index.ts":`, ""},
  } {
    var stdout, stderr bytes.Buffer
    code := run(row.args, &stdout, &stderr)
    if !row.status(code) || !strings.Contains(stdout.String(), row.stdout) || (row.stdout == "") != (stdout.Len() == 0) ||
      !strings.Contains(stderr.String(), row.stderr) || (row.stderr == "") != (stderr.Len() == 0) {
      t.Errorf("%q: status %d, stdout %q, stderr %q", row.args, code, stdout.String(), stderr.String())
    }
  }
}

func refused(code int) bool { return code == 2 }
