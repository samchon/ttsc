package compiler

import (
  "errors"
  "io"
  "os/exec"
  "testing"
  "time"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

type noopCloser struct{}

func (noopCloser) Close() error { return nil }

// TestResidentVersionAndMapperCloseGuards verifies synchronized
// compilerVersion initialization, content-mapper close/exit guards, and the
// unsupported-operation panics on projectReferenceResolutionFS.
//
//  1. Call NewResidentCompilation with a non-empty Version twice (initial write
//     and idempotent re-check) and verify compilerVersion matches.
//  2. Exercise spawnContentMapper with an empty command, contentMapperProcess
//     ExitCode before exit, endContentMapper, and contentMapperCloseError
//     across nil, ErrWaitDelay, ExitError, and unexpected errors.
//  3. Call every mutating/unsupported method of projectReferenceResolutionFS
//     and require each to panic with "should not be called by resolver".
//
// @evidence contracts/testing.md#behavioral-verification Exercises NewResidentCompilation, contentmapper process helpers, and projectReferenceResolutionFS guard methods directly in-process.
// @evidence contracts/testing.md#independent-expectations Expected version assignment, error classifications, and resolver panic messages come directly from each helper's documented contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes empty-command refusal, WaitDelay/ExitError suppression vs real close error, and all six disallowed resolver FS operations.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test starting no child processes or network I/O.
func TestResidentVersionAndMapperCloseGuards(t *testing.T) {
  rc1 := NewResidentCompilation(ResidentCompilationOptions{Version: "7.1.0-unit"})
  rc2 := NewResidentCompilation(ResidentCompilationOptions{Version: "7.1.0-unit"})
  if rc1 == nil || rc2 == nil {
    t.Fatal("NewResidentCompilation returned nil")
  }
  compilerVersionMu.Lock()
  gotVersion := compilerVersion
  compilerVersionMu.Unlock()
  if gotVersion != "7.1.0-unit" {
    t.Fatalf("compilerVersion = %q, want %q", gotVersion, "7.1.0-unit")
  }

  if _, err := spawnContentMapper(nil, t.TempDir(), io.Discard); err == nil {
    t.Fatal("spawnContentMapper accepted empty command")
  }
  proc := &contentMapperProcess{cmd: contentMapperCommand([]string{"mapper"}, t.TempDir(), io.Discard)}
  if code, ok := proc.ExitCode(); ok || code != 0 {
    t.Fatalf("unstarted ExitCode = (%d, %v), want (0, false)", code, ok)
  }
  if err := endContentMapper(noopCloser{}, func() error { return nil }, func() error { return exec.ErrWaitDelay }); err != nil {
    t.Fatalf("endContentMapper returned unexpected error for ErrWaitDelay: %v", err)
  }
  if err := contentMapperCloseError(&exec.ExitError{}); err != nil {
    t.Fatalf("contentMapperCloseError failed to ignore ExitError: %v", err)
  }
  other := errors.New("io error")
  if !errors.Is(contentMapperCloseError(other), other) {
    t.Fatalf("contentMapperCloseError dropped non-exit error: %v", contentMapperCloseError(other))
  }

  resFS := &projectReferenceResolutionFS{}
  rootedFile := tspath.RootedFilePathFromAbsolute("/project/a.ts")
  rootedDir := tspath.RootedDirectoryPathFromAbsolute("/project")
  for _, tc := range []struct {
    name string
    call func()
  }{
    {"WriteFile", func() { _ = resFS.WriteFile(rootedFile, "") }},
    {"AppendFile", func() { _ = resFS.AppendFile(rootedFile, "") }},
    {"Remove", func() { _ = resFS.Remove(rootedFile.AsPath()) }},
    {"Chtimes", func() { _ = resFS.Chtimes(rootedFile.AsPath(), time.Time{}, time.Time{}) }},
    {"GetAccessibleEntries", func() { _ = resFS.GetAccessibleEntries(rootedDir) }},
    {"Stat", func() { _ = resFS.Stat(rootedFile.AsPath()) }},
  } {
    var panicked any
    func() {
      defer func() { panicked = recover() }()
      tc.call()
    }()
    if panicked != "should not be called by resolver" {
      t.Errorf("%s panic = %v, want %q", tc.name, panicked, "should not be called by resolver")
    }
  }
}
