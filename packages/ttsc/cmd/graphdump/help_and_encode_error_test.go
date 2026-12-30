package main

import (
  "bytes"
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

type failingGraphDumpWriter struct{}

func (failingGraphDumpWriter) Write([]byte) (int, error) {
  return 0, errors.New("broken stdout")
}

// TestGraphdumpHelpAndEncodeError verifies that graphdump handles -h help
// requests with exit code 0 and reports streaming stdout write failures from
// encode with exit code 1.
//
//  1. Run command.run with ["-h"] and require exit code 0 and usage text on
//     stderr with empty stdout.
//  2. Prepare a minimal valid project and call encode with a failing stdout
//     writer; require exit code 1 and the writer error on stderr.
//
// @evidence contracts/testing.md#behavioral-verification Exercises command.run and preparedCommand.encode directly over a temporary TypeScript project and failing io.Writer.
// @evidence contracts/testing.md#independent-expectations Expected exit codes (0 for -h, 1 for stdout error) and stderr messages follow the CLI contract directly.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes help exit (0) from broken output stream exit (1) while keeping stdout clean on help.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test using t.TempDir and in-memory writers with no subprocesses.
func TestGraphdumpHelpAndEncodeError(t *testing.T) {
  var stdout, stderr bytes.Buffer
  code := (command{stdout: &stdout, stderr: &stderr}).run([]string{"-h"}, nil)
  if code != 0 || stdout.Len() != 0 || !strings.Contains(stderr.String(), "Usage of graphdump") {
    t.Fatalf("help run mismatch: code=%d stdout=%q stderr=%q", code, stdout.String(), stderr.String())
  }

  dir := t.TempDir()
  if err := os.WriteFile(filepath.Join(dir, "tsconfig.json"), []byte(`{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["index.ts"]}`), 0o600); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(dir, "index.ts"), []byte("export const a = 1;\n"), 0o600); err != nil {
    t.Fatal(err)
  }
  stderr.Reset()
  prepared, prepCode := (command{stdout: failingGraphDumpWriter{}, stderr: &stderr}).prepare([]string{"-cwd", dir})
  if prepCode != 0 || prepared == nil {
    t.Fatalf("prepare failed: code=%d stderr=%q", prepCode, stderr.String())
  }
  defer func() { _ = prepared.program.Close() }()

  if encCode := prepared.encode(nil); encCode != 1 || !strings.Contains(stderr.String(), "broken stdout") {
    t.Fatalf("encode write error mismatch: code=%d stderr=%q", encCode, stderr.String())
  }
}
