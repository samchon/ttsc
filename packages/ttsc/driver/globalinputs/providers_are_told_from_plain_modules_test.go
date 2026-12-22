package globalinputs

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/parser"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestProvidersAreToldFromPlainModules verifies which files can change types of
// a file that does not import them.
//
// A provider that is missed keeps results an edit of it made wrong. A plain
// module taken for one makes every file stale at each of its edits.
//
//  1. Parse one file per declaration form.
//  2. Require the answer of the narrow and of the wide question.
//
// @evidence contracts/testing.md#behavioral-verification Both exported predicates classify real parsed files.
// @evidence contracts/testing.md#independent-expectations TypeScript's rules for scripts, global blocks, module blocks and UMD names state each answer.
// @evidence contracts/testing.md#distinguishing-cases A module block separates the two questions, and each form stands beside a module without it.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over parsed texts; it opens no file and starts no process.
func TestProvidersAreToldFromPlainModules(t *testing.T) {
  t.Parallel()
  for _, row := range []struct {
    name, file, text string
    provides, wide   bool
  }{
    {"a script", "a.ts", "var answer = 1;\n", true, true},
    {"a module", "a.ts", "export const answer = 1;\n", false, false},
    {"a declaration module", "a.d.ts", "export declare const answer: number;\n", false, false},
    {"a global block", "a.ts", "export {};\ndeclare global { var answer: number }\n", true, true},
    {"a module block", "a.ts", "import \"./b\";\ndeclare module \"./b\" { interface B { more: number } }\n", false, true},
    {"a namespace", "a.ts", "export {};\ndeclare namespace Local { const answer: number }\n", false, false},
    {"a UMD name", "a.d.ts", "export declare const answer: number;\nexport as namespace Answer;\n", true, true},
    {"ambient modules alone", "a.d.ts", "declare module \"virtual\" { export const answer: number }\n", false, true},
  } {
    source := parser.ParseSourceFile(
      ast.SourceFileParseOptions{FileName: tspath.RootedFilePathFromAbsolute("/project/" + row.file)}, row.text, core.ScriptKindTS,
    )
    if provides, wide := Provides(source), AffectsProgramWideTypes(source); provides != row.provides || wide != row.wide {
      t.Errorf("%s: provides %v and affects %v, want %v and %v", row.name, provides, wide, row.provides, row.wide)
    }
  }
}
