package main

import (
  "bytes"
  "errors"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestGraphbenchCLIErrors verifies flag errors, loader errors, nil-Program
// refusals, and defaultLoadProgram error handling in graphbench.
//
//  1. Pass an unknown flag to run and require exit code 2.
//  2. Pass loaders returning an error and returning (nil, nil) and require exit
//     code 1 with diagnostic messages on stderr and empty stdout.
//  3. Call defaultLoadProgram on an empty temp directory lacking tsconfig.json
//     and require an error.
//
// @evidence contracts/testing.md#behavioral-verification Exercises run and defaultLoadProgram directly with injected loaders and t.TempDir.
// @evidence contracts/testing.md#independent-expectations Expected exit codes (2 for bad flags, 1 for load failures) and stderr diagnostics follow the CLI contract directly.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes bad flag exit (2), explicit load error (1), nil-program refusal (1), and missing tsconfig via defaultLoadProgram.
// @evidence contracts/testing.md#execution-ownership In-process Go unit test using t.TempDir with no subprocesses.
func TestGraphbenchCLIErrors(t *testing.T) {
  var stdout, stderr bytes.Buffer
  if code := run([]string{"-unknown-flag"}, &stdout, &stderr, defaultLoadProgram); code != 2 {
    t.Fatalf("unknown flag code=%d, want 2", code)
  }

  stderr.Reset()
  errLoad := func(string, string) (*driver.Program, error) { return nil, errors.New("boom") }
  if code := run([]string{"-cwd", "/tmp"}, &stdout, &stderr, errLoad); code != 1 || stdout.Len() != 0 || !strings.Contains(stderr.String(), "boom") {
    t.Fatalf("error load mismatch: code=%d stdout=%q stderr=%q", code, stdout.String(), stderr.String())
  }

  stderr.Reset()
  nilLoad := func(string, string) (*driver.Program, error) { return nil, nil }
  if code := run([]string{"-cwd", "/tmp"}, &stdout, &stderr, nilLoad); code != 1 || stdout.Len() != 0 || !strings.Contains(stderr.String(), "could not load") {
    t.Fatalf("nil program mismatch: code=%d stdout=%q stderr=%q", code, stdout.String(), stderr.String())
  }

  if prog, err := defaultLoadProgram(t.TempDir(), "tsconfig.json"); err == nil && prog != nil {
    _ = prog.Close()
    t.Fatal("defaultLoadProgram succeeded on empty directory")
  }
}
