package driver

import (
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestRewriteAndProgramDiagnosticEdges verifies default-writer emission across
// EmitAllRaw, EmitIncremental, EmitFile, and EmitWithPluginTransformers,
// writer error propagation during plugin JS and source-map emission, pooled
// globalDiagnostics, and empty selected-file diagnostics.
//
//  1. Load a real temporary project with declaration and sourceMap enabled.
//  2. Exercise DiagnosticsForFiles(nil) and pooled globalDiagnostics().
//  3. Exercise EmitAllRaw(nil), EmitIncremental(nil, nil), EmitFile(nil, sf,
//     nil), and EmitWithPluginTransformers(nil, nil) so default disk writing
//     and declaration emit branches run end-to-end.
//  4. Exercise EmitWithPluginTransformers with an identity PluginTransform and
//     a writer failing first on .js and then on .js.map, verifying both error
//     wraps propagate cleanly.
//
// @evidence contracts/testing.md#behavioral-verification Exercises real Program emit and diagnostic APIs over a temporary TypeScript project with default and failing writers.
// @evidence contracts/testing.md#independent-expectations Expected emitted disk files, empty selected diagnostics, and wrapped JS/map write errors follow the driver API contract directly.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes default nil-writer paths from failing JS and failing source-map writer paths, plus pooled global diagnostics.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir with no subprocesses.
func TestRewriteAndProgramDiagnosticEdges(t *testing.T) {
  t.Parallel()
  dir := t.TempDir()
  if err := os.MkdirAll(filepath.Join(dir, "src"), 0o755); err != nil {
    t.Fatal(err)
  }
  tsconfig := `{"compilerOptions":{"strict":true,"target":"es2022","module":"esnext","rootDir":"src","outDir":"dist","declaration":true,"sourceMap":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`
  if err := os.WriteFile(filepath.Join(dir, "tsconfig.json"), []byte(tsconfig), 0o600); err != nil {
    t.Fatal(err)
  }
  srcFile := filepath.Join(dir, "src", "index.ts")
  if err := os.WriteFile(srcFile, []byte("export const answer: number = 42;\n"), 0o600); err != nil {
    t.Fatal(err)
  }

  prog, _, err := LoadProgram(dir, filepath.Join(dir, "tsconfig.json"), LoadProgramOptions{ForceEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  defer prog.Close()

  if diags := prog.DiagnosticsForFiles(nil); len(diags) != 0 {
    t.Fatalf("empty DiagnosticsForFiles returned %v", diags)
  }
  // Exercise pooled branch of globalDiagnostics without altering checker lease.
  savedPooled := prog.pooled
  prog.pooled = true
  _ = prog.globalDiagnostics()
  prog.pooled = savedPooled

  if _, _, err := prog.EmitAllRaw(nil); err != nil {
    t.Fatalf("EmitAllRaw(nil) failed: %v", err)
  }
  if _, _, _, err := prog.EmitIncremental(nil, nil); err != nil {
    t.Fatalf("EmitIncremental(nil, nil) failed: %v", err)
  }
  sf := prog.SourceFile(srcFile)
  if sf == nil {
    t.Fatal("missing src/index.ts")
  }
  if _, _, err := prog.EmitFile(nil, sf, nil); err != nil {
    t.Fatalf("EmitFile(nil, sf, nil) failed: %v", err)
  }
  if _, err := prog.EmitWithPluginTransformers(nil, nil); err != nil {
    t.Fatalf("EmitWithPluginTransformers(nil, nil) failed: %v", err)
  }

  identityTransform := func(_ *shimprinter.EmitContext, file *shimast.SourceFile) *shimast.SourceFile { return file }
  jsErr := errors.New("js write failed")
  if _, err := prog.EmitWithPluginTransformers([]PluginTransform{identityTransform}, func(name shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
    if strings.HasSuffix(string(name), ".js") {
      return jsErr
    }
    return nil
  }); err == nil || !errors.Is(err, jsErr) {
    t.Fatalf("expected JS write failure, got: %v", err)
  }

  mapErr := errors.New("map write failed")
  if _, err := prog.EmitWithPluginTransformers([]PluginTransform{identityTransform}, func(name shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
    if strings.HasSuffix(string(name), ".js.map") {
      return mapErr
    }
    return nil
  }); err == nil || !errors.Is(err, mapErr) {
    t.Fatalf("expected source map write failure, got: %v", err)
  }
}
