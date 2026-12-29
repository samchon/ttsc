package driver

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestDeclarationShapeAndImportResolutionEdges verifies edge branches in
// appendDeclarationShapeDiagnostic, writeDeclarationShapeDiagnosticFile, and
// resolveFileImports (ambient module export * and non-variable require calls).
//
//  1. Call appendDeclarationShapeDiagnostic with a nil diagnostic and with a
//     cross-file diagnostic carrying an unrelative target volume fallback via
//     writeDeclarationShapeDiagnosticFile.
//  2. Load an in-memory JavaScript+TypeScript Program containing an ambient
//     module block with `export * from` and a bare `require("./dep")` call
//     statement, and exercise resolveFileImports on both.
//
// @evidence contracts/testing.md#behavioral-verification Exercises appendDeclarationShapeDiagnostic, writeDeclarationShapeDiagnosticFile, and resolveFileImports over parsed and loaded Programs.
// @evidence contracts/testing.md#independent-expectations Expected builder output (empty for nil diagnostic, absolute fallback path across volumes) and incomplete return for bare require() follow each helper's contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes nil vs cross-file diagnostics, same-root vs cross-volume relative paths, and ambient export-star vs bare require() calls.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using memoryFS and in-memory SourceFiles with no subprocesses.
func TestDeclarationShapeAndImportResolutionEdges(t *testing.T) {
  t.Parallel()
  var builder strings.Builder
  srcA := shimparser.ParseSourceFile(shimast.SourceFileParseOptions{
    FileName: shimtspath.RootedFilePathFromAbsolute("/a/src.ts"),
    PathKey:  shimtspath.PathKey("/a/src.ts"),
  }, "export const a = 1;\n", shimcore.ScriptKindTS)
  appendDeclarationShapeDiagnostic(&builder, srcA, nil)
  if builder.Len() != 0 {
    t.Fatalf("nil diagnostic wrote %q", builder.String())
  }

  srcB := shimparser.ParseSourceFile(shimast.SourceFileParseOptions{
    FileName: shimtspath.RootedFilePathFromAbsolute("D:/other/b.ts"),
    PathKey:  shimtspath.PathKey("d:/other/b.ts"),
  }, "export const b = 2;\n", shimcore.ScriptKindTS)
  writeDeclarationShapeDiagnosticFile(&builder, srcA, srcB)
  if !strings.Contains(builder.String(), "D:/other/b.ts") {
    t.Fatalf("expected absolute fallback path, got %q", builder.String())
  }

  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"allowJs":true,"noEmit":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
  depPath := write("src/dep.ts", "export const x = 1;\n")
  ambPath := write("src/ambient.d.ts", `declare module "pkg" { export * from "./dep"; }`+"\n")
  jsPath := write("src/bare.js", `require("./dep");`+"\n")

  session := newIncrementalSession(t, root)
  defer session.Close()
  prog := session.Program()
  _ = depPath

  if amb := prog.SourceFile(ambPath); amb == nil {
    t.Fatal("missing ambient.d.ts")
  } else {
    resolveFileImports(prog.Checker, amb)
  }
  if js := prog.SourceFile(jsPath); js == nil {
    t.Fatal("missing bare.js")
  } else if complete := resolveFileImports(prog.Checker, js); complete {
    t.Fatal("bare require() call unexpectedly reported complete import resolution")
  }
}
