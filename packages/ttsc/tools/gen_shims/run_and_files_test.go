package main

import (
  "bytes"
  "errors"
  "path/filepath"
  "strings"
  "testing"
)

// TestRunStaleAndWriteFiles verifies CLI flag handling, -check staleness
// detection, file writing and error propagation in gen_shims without invoking
// packages.Load.
//
//  1. Run with an invalid flag and with a failing generator and require errors.
//  2. Run -check against a missing file (expect stale error), run write mode
//     (expect file written and announced on stdout), then re-run -check (expect nil).
//
// @evidence contracts/testing.md#behavioral-verification Exercises run, staleFiles and writeFilesTo directly over t.TempDir with an injected generator callback.
// @evidence contracts/testing.md#independent-expectations Expected file contents, stale diagnostics and error propagation follow the CLI contract directly.
// @evidence contracts/testing.md#distinguishing-cases Covers invalid flag, generator error, stale missing file, write success, write error into missing dir, and clean -check.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test over t.TempDir with zero subprocesses.
func TestRunStaleAndWriteFiles(t *testing.T) {
  dir := t.TempDir()
  target := filepath.Join(dir, "shim.go")
  outputs := []generatedFile{{path: target, source: []byte("package demo\n")}}
  var gotInternal string
  gen := func(_ string, internalPrefix string) ([]generatedFile, error) {
    gotInternal = internalPrefix
    return outputs, nil
  }

  var stdout bytes.Buffer
  if err := run([]string{"-unknown-flag"}, &stdout, gen); err == nil {
    t.Fatal("expected flag parse error")
  }
  if err := run([]string{"-shim", dir}, &stdout, func(string, string) ([]generatedFile, error) {
    return nil, errors.New("gen failed")
  }); err == nil || !strings.Contains(err.Error(), "gen failed") {
    t.Fatalf("expected generator error, got %v", err)
  }
  if err := run([]string{"-shim", dir, "-internal", "example.com/custom/", "-check"}, &stdout, gen); err == nil || !strings.Contains(err.Error(), "stale generated files") {
    t.Fatalf("expected stale error before write, got %v", err)
  }
  if gotInternal != "example.com/custom/" {
    t.Fatalf("expected custom internal prefix passed to generator, got %q", gotInternal)
  }
  if err := run([]string{"-shim", dir}, &stdout, gen); err != nil {
    t.Fatalf("write run failed: %v", err)
  }
  if !strings.Contains(stdout.String(), target) {
    t.Fatalf("stdout %q did not announce %q", stdout.String(), target)
  }
  if err := run([]string{"-shim", dir, "-check"}, &stdout, gen); err != nil {
    t.Fatalf("clean -check failed: %v", err)
  }
  if err := writeFilesTo([]generatedFile{{path: filepath.Join(dir, "missing", "shim.go"), source: []byte("x")}}, &stdout); err == nil {
    t.Fatal("expected write error for missing parent directory")
  }
}
