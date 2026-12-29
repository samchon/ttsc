package main

import (
  "bytes"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestGraphdumpReturnsErrorOnUnparseableTsconfig verifies that graphdump exits
// with status 1 and writes a diagnostic to stderr when LoadProgram returns no
// Program (nil Program with config-parsing diagnostics).
//
//  1. Write a malformed tsconfig.json into a temporary directory.
//  2. Run command.run against that directory and assert exit status 1 and a
//     clear stderr message without writing partial JSON to stdout.
//
// @evidence contracts/testing.md#behavioral-verification Calls command.run directly in-process against a temp directory containing a malformed tsconfig.json.
// @evidence contracts/testing.md#independent-expectations Unparseable project configuration yields a nil Program, exit code 1, empty stdout and an explanatory stderr diagnostic.
// @evidence contracts/testing.md#distinguishing-cases Exercises the nil-Program load failure path distinct from flag parse errors and successful dumps.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test owned by cmd/graphdump using t.TempDir without spawning git or native binaries.
func TestGraphdumpReturnsErrorOnUnparseableTsconfig(t *testing.T) {
  dir := t.TempDir()
  if err := os.WriteFile(filepath.Join(dir, "tsconfig.json"), []byte(`{"compilerOptions": {`), 0o644); err != nil {
    t.Fatal(err)
  }
  var stdout, stderr bytes.Buffer
  code := command{stdout: &stdout, stderr: &stderr}.run([]string{"-cwd", dir, "-tsconfig", "tsconfig.json"}, nil)
  if code != 1 {
    t.Fatalf("run() status = %d, want 1 (stderr=%q)", code, stderr.String())
  }
  if stdout.Len() != 0 {
    t.Errorf("expected empty stdout on failure, got %q", stdout.String())
  }
  if !strings.Contains(stderr.String(), "could not load") {
    t.Errorf("stderr = %q, want 'could not load'", stderr.String())
  }
}
