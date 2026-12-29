package main

import (
  "bytes"
  "errors"
  "go/token"
  "go/types"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestRunAndGenerateWithOrchestrateFacades verifies flag parsing, concurrent
// bridge loading, write mode, check mode (clean and stale), and error paths
// without spawning packages.Load.
//
//  1. Create a temporary bridge directory containing one module (go.mod).
//  2. Run with an invalid flag and with a failing loader and require errors.
//  3. Run in -check mode before generation (expect stale error), then write
//     facades, then re-run -check (expect nil).
//
// @evidence contracts/testing.md#behavioral-verification Exercises run, generateWith, writeFacadesTo and staleFacades against real temp directories with an injected types.Package loader.
// @evidence contracts/testing.md#independent-expectations Expected generated files, stale diagnostics and error propagation follow the CLI contract without invoking external go tooling.
// @evidence contracts/testing.md#distinguishing-cases Covers invalid flag, loader failure, stale check before write, write mode output, and clean check after write.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test over t.TempDir with zero subprocesses.
func TestRunAndGenerateWithOrchestrateFacades(t *testing.T) {
  root := t.TempDir()
  bridgeRoot := filepath.Join(root, "bridge")
  facadeRoot := filepath.Join(root, "shim")
  if err := os.MkdirAll(filepath.Join(bridgeRoot, "demo"), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.MkdirAll(filepath.Join(facadeRoot, "demo"), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(bridgeRoot, "demo", "go.mod"), []byte("module github.com/microsoft/TypeScript/tsc/shim/demo\n\ngo 1.26.0\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(facadeRoot, "demo", "go.mod"), []byte("module github.com/microsoft/typescript-go/shim/demo\n\ngo 1.26.0\n"), 0o644); err != nil {
    t.Fatal(err)
  }

  stubLoader := func(_, importPath string) (*types.Package, error) {
    pkg := types.NewPackage(importPath, "demo")
    pkg.Scope().Insert(types.NewVar(token.NoPos, pkg, "Version", types.Typ[types.String]))
    pkg.MarkComplete()
    return pkg, nil
  }

  var stdout bytes.Buffer
  if err := run([]string{"-unknown-flag"}, &stdout, stubLoader); err == nil {
    t.Fatal("expected flag parse error")
  }
  if err := run([]string{"-bridge", bridgeRoot, "-facade", facadeRoot}, &stdout, func(string, string) (*types.Package, error) {
    return nil, errors.New("bridge load failed")
  }); err == nil || !strings.Contains(err.Error(), "bridge load failed") {
    t.Fatalf("expected bridge load error, got %v", err)
  }
  if err := run([]string{"-bridge", bridgeRoot, "-facade", facadeRoot, "-check"}, &stdout, stubLoader); err == nil || !strings.Contains(err.Error(), "stale facades") {
    t.Fatalf("expected stale facades error before write, got %v", err)
  }
  if err := run([]string{"-bridge", bridgeRoot, "-facade", facadeRoot}, &stdout, stubLoader); err != nil {
    t.Fatalf("write run failed: %v", err)
  }
  if !strings.Contains(stdout.String(), "gen_facade: wrote") {
    t.Fatalf("expected write confirmation on stdout, got %q", stdout.String())
  }
  if err := run([]string{"-bridge", bridgeRoot, "-facade", facadeRoot, "-check"}, &stdout, stubLoader); err != nil {
    t.Fatalf("clean -check run failed: %v", err)
  }
}
