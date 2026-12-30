package linthost

import (
  "path/filepath"
  "slices"
  "testing"
  "weak"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestCheckLoadedProgramLintsOnlyFilesItAffects verifies a borrowed Program
// lints the files an edit can reach and no others (#2130, #2131).
//
// The linked route dropped every type-scoped result when the borrowed Program
// was replaced, so one edited file linted the project again.
//
//  1. Check a chain and an unrelated file through the borrowed route.
//  2. Replace the Program after a body edit, naming that file and no moved
//     declaration.
//  3. Require the rule to run on the edited file only.
//  4. Replace it again after an edit of a type that a global declaration names,
//     and require the rule to run on every file.
//
// @evidence contracts/testing.md#behavioral-verification CheckLoadedProgram runs a registered type-scoped rule on a real borrowed Program.
// @evidence contracts/testing.md#independent-expectations The file list follows from the edit and the empty declaration history.
// @evidence contracts/testing.md#distinguishing-cases The first check runs on every file; the body edit runs on one. The type edit reaches a global declaration, which only a checker of the borrowed Program can relate to it.
// @evidence contracts/testing.md#execution-ownership In-process Programs over a temporary project; both are closed.
func TestCheckLoadedProgramLintsOnlyFilesItAffects(t *testing.T) {
  runBesideOthers(t)
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES2022"],"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
  edited := filepath.Join(root, "src", "a.ts")
  const shape = "export interface Shape { size: number }\n"
  writeFile(t, edited, shape+"export function value(): number { return 1; }\n")
  writeFile(t, filepath.Join(root, "src", "p.ts"), "import { type Shape } from \"./a\";\ndeclare global { interface Box { value: Shape } }\n")
  writeFile(t, filepath.Join(root, "src", "b.ts"), "import { value } from \"./a\";\nexport const next = value();\n")
  writeFile(t, filepath.Join(root, "src", "x.ts"), "export const other = 1;\n")
  recorder := recordTypeRule(t, root)
  writeFile(t, filepath.Join(root, "lint.config.json"), `{"rules":{"`+recordedTypeRuleName+`":"error"}}`)
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  load := func() *program {
    t.Helper()
    prog, diagnostics, err := loadProgram(root, "tsconfig.json", loadProgramOptions{forceNoEmit: true, needsRuleChecker: true, process: fixtureProcess})
    if err != nil || len(diagnostics) != 0 || prog == nil {
      t.Fatalf("load: diagnostics=%v err=%v", diagnostics, err)
    }
    return prog
  }
  first := load()
  defer first.close()
  var state LoadedProgramCheckState
  if _, err := state.CheckLoadedProgram(first.tsProgram, first.parsed, first.checker, osvfs.FS(), args, LoadedProgramHistory{}); err != nil {
    t.Fatal(err)
  }
  if got := recorder.take(); !slices.Equal(got, []string{"a.ts", "b.ts", "p.ts", "x.ts"}) {
    t.Fatalf("load ran on %v", got)
  }

  writeFile(t, edited, shape+"export function value(): number { return 1 + 2; }\n")
  if !first.applyChange(edited) {
    t.Fatal("the edit did not update the Program")
  }
  history := LoadedProgramHistory{
    Changes: func() ([]string, bool) { return []string{edited}, true },
    Declarations: func(weak.Pointer[shimcompiler.Program]) (map[shimtspath.PathKey]struct{}, bool) {
      return map[shimtspath.PathKey]struct{}{}, true
    },
  }
  // The updated Program has no checker until its owner asks for one.
  if _, err := state.CheckLoadedProgram(first.tsProgram, first.parsed, first.ruleChecker(), osvfs.FS(), args, history); err != nil {
    t.Fatal(err)
  }
  if got := recorder.take(); !slices.Equal(got, []string{"a.ts"}) {
    t.Fatalf("the edit ran on %v, want [a.ts]", got)
  }

  writeFile(t, edited, "export interface Shape { size: string }\nexport function value(): number { return 1 + 2; }\n")
  if !first.applyChange(edited) {
    t.Fatal("the edit of the type did not update the Program")
  }
  history.Declarations = func(weak.Pointer[shimcompiler.Program]) (map[shimtspath.PathKey]struct{}, bool) {
    return map[shimtspath.PathKey]struct{}{first.sourceFileByPath(edited).PathKey(): {}}, true
  }
  if _, err := state.CheckLoadedProgram(first.tsProgram, first.parsed, first.ruleChecker(), osvfs.FS(), args, history); err != nil {
    t.Fatal(err)
  }
  if got := recorder.take(); !slices.Equal(got, []string{"a.ts", "b.ts", "p.ts", "x.ts"}) {
    t.Fatalf("the edit of the type ran on %v, want every file", got)
  }
}
