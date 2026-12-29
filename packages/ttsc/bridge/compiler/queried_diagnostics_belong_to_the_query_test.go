package compiler

import (
  "slices"
  "testing"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/checker"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

// TestQueriedDiagnosticsBelongToTheQuery verifies which findings of a checker
// count as those of one question a plugin asked it.
//
// The checker keeps every finding it ever made in one collection. A report
// without a selection would name files that the compiler skips, and repeat
// what the checker already held.
//
//  1. Ask the type of a value whose initializer names nothing, in a source, an
//     unchecked source and plain JavaScript. Only the source's finding counts.
//  2. Ask for the result of a generator whose library type is missing, which is
//     a finding without a file.
//  3. Repeat each question, and require nothing.
//  4. Ask once more on a new Program under a report that keeps nothing.
//
// @evidence contracts/testing.md#behavioral-verification ResidentDiagnostics.Queried observes a real checker that a question makes evaluate lazy types.
// @evidence contracts/testing.md#independent-expectations Error 2304 names an unknown name and 2318 a missing global type; the compiler reports neither for unchecked files.
// @evidence contracts/testing.md#distinguishing-cases The same initializer stands in a checked, an unchecked and a JavaScript file.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a disk in memory; it starts no process.
func TestQueriedDiagnosticsBelongToTheQuery(t *testing.T) {
  library := ""
  for _, name := range []string{"Array<T>", "Boolean", "CallableFunction", "Function", "IArguments", "NewableFunction", "Number", "Object", "RegExp", "String"} {
    library += "interface " + name + " {}\n"
  }
  disk := vfstest.FromMap(map[string]any{
    "/project/tsconfig.json": `{"compilerOptions":{"noLib":true,"types":[],"strict":true,"allowJs":true,"outDir":"out"},"include":["src"]}`,
    "/project/src/lib.d.ts":  library,
    "/project/src/bad.ts":    "export const value = missing;\n",
    "/project/src/skip.ts":   "// @ts-nocheck\nexport const value = missing;\n",
    "/project/src/plain.js":  "export const value = missing;\n",
    "/project/src/walk.ts":   "export function* value() { yield 1; }\n",
  }, tspath.CaseSensitive)
  for _, row := range []struct {
    name  tspath.RootedFilePath
    codes []int32
  }{
    {"/project/src/bad.ts", []int32{2304}},
    {"/project/src/skip.ts", nil},
    {"/project/src/plain.js", nil},
    {"/project/src/walk.ts", []int32{2318}},
  } {
    for _, silent := range []bool{false, true} {
      program := loadMemoryProgram(t, disk, "/project/tsconfig.json", false)
      types, done := program.GetTypeChecker(t.Context())
      file := program.GetSourceFile(row.name)
      ask := func() {
        value := types.GetTypeOfSymbol(file.Symbol.Exports().Get("value"))
        for _, signature := range types.GetSignaturesOfType(value, checker.SignatureKindCall) {
          types.GetReturnTypeOfSignature(signature)
        }
      }
      var state ResidentDiagnostics
      asked := 0
      if silent {
        state.Report = func(found []*innerast.Diagnostic) []*innerast.Diagnostic {
          asked += len(found)
          return nil
        }
      }
      var codes []int32
      for _, diagnostic := range state.Queried(program, types, ask) {
        if !slices.Contains(codes, diagnostic.Code()) {
          codes = append(codes, diagnostic.Code())
        }
      }
      if silent {
        if codes != nil || (asked == 0) != (row.codes == nil) {
          t.Errorf("%s: a silent report was asked for %d findings and gave %v", row.name, asked, codes)
        }
      } else if !slices.Equal(codes, row.codes) {
        t.Errorf("%s: found %v, want %v", row.name, codes, row.codes)
      }
      if again := state.Queried(program, types, ask); len(again) != 0 {
        t.Errorf("%s: repeated %v", row.name, again)
      }
      done()
    }
  }
}
