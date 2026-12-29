package driver

import (
  "os"
  "path/filepath"
  "sync"
  "sync/atomic"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestSerializedWriteFileContainmentAndSerialization verifies that the shared
// serializedWriteFile wrapper used by emitAllRaw and EmitIncremental blocks
// paths escaping outDir (setting SkippedDtsWrite), serializes concurrent writer
// invocations, and falls back to DefaultWriteFile when writeFile is nil.
//
//  1. Load a Program with an explicit outDir inside a temporary directory.
//  2. Call serializedWriteFile with an escaping path and assert SkippedDtsWrite
//     becomes true and the inner callback is not invoked.
//  3. Call serializedWriteFile concurrently from multiple goroutines for paths
//     inside outDir and assert peak concurrent execution inside the callback is 1.
//  4. Call serializedWriteFile(nil) for an in-bounds path and verify the file
//     is written on disk through DefaultWriteFile.
//
// @evidence contracts/testing.md#behavioral-verification Exercises Program.serializedWriteFile directly on a minimal Program loaded in t.TempDir.
// @evidence contracts/testing.md#independent-expectations Out-of-bounds rejection (SkippedDtsWrite=true, zero inner calls), mutual exclusion (max active count 1 across 8 goroutines) and exact disk bytes for nil writer follow from the WriteFile serialization and outDir containment contracts.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes escaping outDir paths, concurrent in-bounds invocations and nil-writer default disk writes.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test owned by package driver using t.TempDir with no subprocesses or native builds.
func TestSerializedWriteFileContainmentAndSerialization(t *testing.T) {
  dir := t.TempDir()
  tsconfig := `{"compilerOptions":{"outDir":"dist"}}`
  if err := os.WriteFile(filepath.Join(dir, "tsconfig.json"), []byte(tsconfig), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(dir, "index.ts"), []byte("export const v = 1;\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  prog, diags, err := LoadProgram(dir, "tsconfig.json", LoadProgramOptions{})
  if err != nil || prog == nil {
    t.Fatalf("LoadProgram = (%v, %v, %v), want loaded program", prog, diags, err)
  }
  defer func() { _ = prog.Close() }()

  var active, maxActive, calls atomic.Int32
  wrapped := prog.serializedWriteFile(func(_ shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
    cur := active.Add(1)
    for {
      prev := maxActive.Load()
      if cur <= prev || maxActive.CompareAndSwap(prev, cur) {
        break
      }
    }
    calls.Add(1)
    active.Add(-1)
    return nil
  })

  escaped := shimtspath.RootedFilePathFromAbsolute(filepath.ToSlash(filepath.Join(dir, "outside.js")))
  data := &shimcompiler.WriteFileData{}
  if err := wrapped(escaped, "bad", data); err != nil {
    t.Fatalf("wrapped(escaped) error = %v, want nil", err)
  }
  if !data.SkippedDtsWrite {
    t.Error("expected SkippedDtsWrite = true for path escaping outDir")
  }
  if calls.Load() != 0 {
    t.Errorf("inner callback ran %d times for escaping path, want 0", calls.Load())
  }

  inBounds := shimtspath.RootedFilePathFromAbsolute(filepath.ToSlash(filepath.Join(dir, "dist", "index.js")))
  var wg sync.WaitGroup
  for range 8 {
    wg.Add(1)
    go func() {
      defer wg.Done()
      if err := wrapped(inBounds, "ok", &shimcompiler.WriteFileData{}); err != nil {
        t.Errorf("wrapped(inBounds) error = %v", err)
      }
    }()
  }
  wg.Wait()
  if maxActive.Load() != 1 {
    t.Errorf("max concurrent writer invocations = %d, want 1", maxActive.Load())
  }
  if calls.Load() != 8 {
    t.Errorf("total writer calls = %d, want 8", calls.Load())
  }

  defaultWrapped := prog.serializedWriteFile(nil)
  defaultTarget := filepath.Join(dir, "dist", "default.js")
  if err := defaultWrapped(shimtspath.RootedFilePathFromAbsolute(filepath.ToSlash(defaultTarget)), "export const ok = true;\n", nil); err != nil {
    t.Fatalf("serializedWriteFile(nil) error = %v", err)
  }
  raw, err := os.ReadFile(defaultTarget)
  if err != nil || string(raw) != "export const ok = true;\n" {
    t.Fatalf("default write content = (%q, %v), want %q", string(raw), err, "export const ok = true;\n")
  }
}
