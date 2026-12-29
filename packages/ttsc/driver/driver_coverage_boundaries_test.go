package driver

import (
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

type failingEmitTransformPlugin struct{}

func (failingEmitTransformPlugin) EmitTransform(PluginContext) (PluginTransform, error) {
  return nil, errors.New("emit transform init failed")
}

// TestDriverCoverageBoundaries verifies cross-platform environment folding,
// plugin emit error handling, EmitGeneration guards, rewrite error paths and
// declaration-shape diagnostic formatting boundaries.
//
//  1. Exercise readEnvironmentWithCase with case-insensitive matching so Windows
//     case-aliasing deduplication is verified on every OS.
//  2. Exercise EmitGeneration refusal on nil and non-ReadOnly programs,
//     DiagnosticsForFiles with a recorded mapperDependencyError, and
//     EmitWithPluginTransformers error paths (pooled program refusal, failing
//     EmitTransformPlugin, JS/map writer errors, nil writer fallback, and
//     pluginEmitHost.WriteFile).
//  3. Exercise EmitFile unknown-source error, applyRewrites invalid-JS and
//     long-preview missing-call errors, and appendDeclarationShapeDiagnostic
//     with nil, cross-file and related-information diagnostics.
//
// @evidence contracts/testing.md#behavioral-verification Exercises readEnvironmentWithCase, EmitGeneration, DiagnosticsForFiles, EmitWithPluginTransformer, writePluginEmitOutput, EmitFile, applyRewrites and DeclarationShapeDigest directly on minimal temp Programs.
// @evidence contracts/testing.md#independent-expectations First-read env pinning under case-insensitivity, explicit error messages for refused emit/rewrite/generation boundaries and cross-drive fallback path spelling derive from each method's documented contract.
// @evidence contracts/testing.md#distinguishing-cases Covers case-insensitive env deduplication, nil/non-ReadOnly EmitGeneration, pooled-program refusal, JS/map write failures, failing EmitTransformPlugin, unknown emit source, invalid JS/long-preview rewrites and cross-file declaration diagnostics.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test owned by package driver using t.TempDir with no external hosts or builds.
func TestDriverCoverageBoundaries(t *testing.T) {
  // 1. Cross-platform Windows case-insensitive environment deduplication.
  scopes := newPluginHostInputScopes()
  t.Setenv("TTSC_TEST_ENV_CASE_KEY", "first")
  v1, ok1 := scopes.readEnvironmentWithCase("TTSC_TEST_ENV_CASE_KEY", true)
  t.Setenv("TTSC_TEST_ENV_CASE_KEY", "second")
  v2, ok2 := scopes.readEnvironmentWithCase("ttsc_test_env_case_key", true)
  if !ok1 || !ok2 || v1 != "first" || v2 != "first" {
    t.Fatalf("case-insensitive env lookup = (%q,%v)/(%q,%v), want first/first", v1, ok1, v2, ok2)
  }

  // 2. Nil / non-ReadOnly EmitGeneration and mapperDependencyError.
  var nilProg *Program
  if _, err := nilProg.EmitGeneration(); err == nil {
    t.Error("nilProg.EmitGeneration() = nil, want error")
  }

  dir := t.TempDir()
  tsconfig := `{"compilerOptions":{"sourceMap":true,"outDir":"dist"}}`
  if err := os.WriteFile(filepath.Join(dir, "tsconfig.json"), []byte(tsconfig), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(dir, "index.ts"), []byte("export const value = 1;\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  prog, diags, err := LoadProgram(dir, "tsconfig.json", LoadProgramOptions{})
  if err != nil || prog == nil {
    t.Fatalf("LoadProgram = (%v, %v, %v), want loaded program", prog, diags, err)
  }
  defer func() { _ = prog.Close() }()

  if _, err := prog.EmitGeneration(); err == nil || !strings.Contains(err.Error(), "ReadOnly") {
    t.Errorf("non-ReadOnly EmitGeneration() = %v, want ReadOnly error", err)
  }

  prog.mapperDependencyError = errors.New("mapper deps failed")
  gotDiags := prog.DiagnosticsForFiles([]*shimast.SourceFile{})
  prog.mapperDependencyError = nil
  if len(gotDiags) != 1 || !strings.Contains(gotDiags[0].Message, "mapper deps failed") {
    t.Errorf("DiagnosticsForFiles(empty) with mapperDependencyError = %#v", gotDiags)
  }

  // Pooled Program refuses EmitWithPluginTransformers when a transform is active.
  prog.pooled = true
  noopTransform := func(_ *shimprinter.EmitContext, sf *shimast.SourceFile) *shimast.SourceFile { return sf }
  if _, err := prog.EmitWithPluginTransformer(noopTransform, nil); err == nil || !strings.Contains(err.Error(), "pooled Program") {
    t.Errorf("EmitWithPluginTransformer on pooled program = %v, want pooled Program error", err)
  }
  prog.pooled = false

  // Failing JS writeFile and failing .map writeFile in EmitWithPluginTransformers.
  if _, err := prog.EmitWithPluginTransformer(noopTransform, func(name shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
    if strings.HasSuffix(string(name), ".js") {
      return errors.New("js write failed")
    }
    return nil
  }); err == nil || !strings.Contains(err.Error(), "js write failed") {
    t.Errorf("EmitWithPluginTransformer JS write error = %v", err)
  }
  if _, err := prog.EmitWithPluginTransformer(noopTransform, func(name shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
    if strings.HasSuffix(string(name), ".map") {
      return errors.New("map write failed")
    }
    return nil
  }); err == nil || !strings.Contains(err.Error(), "map write failed") {
    t.Errorf("EmitWithPluginTransformer map write error = %v", err)
  }

  // Default writer fallback in writePluginEmitOutput and pluginEmitHost.WriteFile.
  outFile := shimtspath.RootedFilePathFromAbsolute(filepath.ToSlash(filepath.Join(dir, "dist", "direct.js")))
  if err := prog.writePluginEmitOutput(outFile, "export const d = 1;\n", nil, nil); err != nil {
    t.Fatalf("writePluginEmitOutput(default) = %v", err)
  }
  host := &pluginEmitHost{program: prog.TSProgram, checker: prog.Checker}
  if err := host.WriteFile(outFile, "export const d = 2;\n"); err != nil {
    t.Fatalf("pluginEmitHost.WriteFile = %v", err)
  }

  // Failing EmitTransformPlugin surfaces error through EmitWithPluginTransformers.
  failingEntries := []PluginEntry{{Name: "fail-emit", Plugin: failingEmitTransformPlugin{}}}
  failProg, _, err := LoadProgram(dir, "tsconfig.json", LoadProgramOptions{LinkedPlugins: &failingEntries})
  if err != nil || failProg == nil {
    t.Fatalf("LoadProgram(failingEmitTransformPlugin) = (%v, %v)", failProg, err)
  }
  defer func() { _ = failProg.Close() }()
  if _, err := failProg.EmitLinkedTransforms(nil); err == nil || !strings.Contains(err.Error(), "emit transform init failed") {
    t.Errorf("EmitLinkedTransforms(failing plugin) = %v", err)
  }

  // 3. EmitFile unknown source + applyRewrites invalid JS & >400-byte preview.
  foreign := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute(filepath.ToSlash(filepath.Join(dir, "foreign.ts")))},
    "export const x = 1;\n",
    shimcore.ScriptKindTS,
  )
  if _, _, err := prog.EmitFile(nil, foreign, nil); err == nil || !strings.Contains(err.Error(), "unknown emit source") {
    t.Errorf("EmitFile(foreign) = %v, want unknown emit source", err)
  }

  rs := NewRewriteSet()
  rs.Add(Rewrite{File: foreign, RootName: "pkg", Method: "missingCall", Replacement: "0"})
  srcKey := filepath.ToSlash(string(foreign.FileName()))
  outJS := filepath.Join(dir, "foreign.js")
  if _, err := applyRewrites(outJS, "function ( { invalid", srcKey, rs, map[string]int{}); err == nil || !strings.Contains(err.Error(), "invalid emitted JavaScript") {
    t.Errorf("applyRewrites(invalid JS) = %v", err)
  }
  longValidJS := "const pad = \"" + strings.Repeat("a", 450) + "\";\n"
  if _, err := applyRewrites(outJS, longValidJS, srcKey, rs, map[string]int{}); err == nil || !strings.Contains(err.Error(), "…") {
    t.Errorf("applyRewrites(missing call long preview) = %v", err)
  }

  // 4. Declaration-shape diagnostic formatting edge cases (nil, cross-file, cross-root, related).
  var sig strings.Builder
  appendDeclarationShapeDiagnostic(&sig, foreign, nil)
  if sig.Len() != 0 {
    t.Errorf("appendDeclarationShapeDiagnostic(nil) wrote %q", sig.String())
  }
  other := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute("/other-root/other.ts")},
    "export const y = 2;\n",
    shimcore.ScriptKindTS,
  )
  writeDeclarationShapeDiagnosticFile(&sig, foreign, other)
  if sig.Len() == 0 {
    t.Error("writeDeclarationShapeDiagnosticFile wrote empty string")
  }
  sfWin := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute("C:/proj/a.ts")},
    "export const a = 1;\n",
    shimcore.ScriptKindTS,
  )
  sfOtherDrive := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute("D:/other/b.ts")},
    "export const b = 2;\n",
    shimcore.ScriptKindTS,
  )
  sig.Reset()
  writeDeclarationShapeDiagnosticFile(&sig, sfWin, sfOtherDrive)
  if sig.String() != "D:/other/b.ts" {
    t.Errorf("cross-drive writeDeclarationShapeDiagnosticFile = %q, want D:/other/b.ts", sig.String())
  }

  // Trigger real cross-file declaration diagnostics (TS4023) through DeclarationShapeDigest.
  declDir := t.TempDir()
  if err := os.WriteFile(filepath.Join(declDir, "tsconfig.json"), []byte(`{"compilerOptions":{"declaration":true,"noEmit":true}}`), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(declDir, "internal.ts"), []byte("interface Secret { x: number }\nexport function makeSecret(): Secret { return { x: 1 }; }\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(declDir, "api.ts"), []byte("import { makeSecret } from './internal';\nexport const exposed = makeSecret();\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  declProg, _, err := LoadProgram(declDir, "tsconfig.json", LoadProgramOptions{})
  if err != nil || declProg == nil {
    t.Fatalf("LoadProgram(declDir) = (%v, %v)", declProg, err)
  }
  defer func() { _ = declProg.Close() }()
  apiSF := declProg.SourceFile(filepath.Join(declDir, "api.ts"))
  if apiSF == nil {
    t.Fatal("missing api.ts")
  }
  if digest, err := declProg.DeclarationShapeDigest(apiSF); err != nil || digest == "" {
    t.Fatalf("DeclarationShapeDigest(api.ts) = (%q, %v), want non-empty digest", digest, err)
  }
}
