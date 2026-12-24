package linthost

import (
  "path/filepath"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestResidentProgramBuildsItsCheckerForTheFirstReader verifies that a warm
// Program gets its standalone checker when a rule reads one, keeps it for the
// generation, and stays without one while no such rule runs.
//
//  1. Lint a file with a rule that reads no types, then with one that does.
//     Acquire the Program again, as a later verb would.
//  2. Edit another file and lint the first one again, whose findings stand.
//  3. Run a project rule that declines the checker over the edited Program, then
//     one that reads it twice.
//  4. Remember a generation with an error, update past it and put it back. Its
//     checker and its report return with it.
//
// @evidence contracts/testing.md#behavioral-verification The resident cache, its update and real lint cycles decide when the Program holds a checker.
// @evidence contracts/testing.md#independent-expectations Each rule records the checker it was handed, so the number of readers states when one is due.
// @evidence contracts/testing.md#distinguishing-cases The same typed rule runs over a new file and over one whose findings stand, and only the first may build a checker. The Program pointer separates a missing checker from a second load.
// @evidence contracts/testing.md#execution-ownership Registered doubles that end with the test over one temporary project; no editor or daemon starts.
func TestResidentProgramBuildsItsCheckerForTheFirstReader(t *testing.T) {
  root := seedLintProject(t, "import { other } from \"./other\";\nexport const main = other;\n")
  main, other := filepath.Join(root, "src", "main.ts"), filepath.Join(root, "src", "other.ts")
  writeFile(t, other, "export const other = 1;\n")
  opts := &lspCommandOptions{cwd: root, tsconfig: filepath.Join(root, "tsconfig.json")}
  cache := newResidentProgramCache()
  defer cache.invalidate()
  acquire := func() *program {
    t.Helper()
    prog, diags, _, err := cache.acquire(opts)
    if err != nil || prog == nil || len(diags) != 0 {
      t.Fatalf("acquire: program=%v diagnostics=%v error=%v", prog != nil, diags, err)
    }
    return prog
  }
  prog := acquire()

  var read []*shimchecker.Checker
  syntax := newPassRuleEngine(t, &passRule{
    name:  "test/reads-syntax",
    scope: publicrule.FileCacheAST,
    check: func(*Context, *shimast.Node) {},
  })
  typed := newPassRuleEngine(t, &passRule{
    name:  "test/reads-types",
    typed: true,
    scope: publicrule.FileCacheTypes,
    check: func(ctx *Context, _ *shimast.Node) { read = append(read, ctx.Checker) },
  })
  syntaxState, typedState := &LoadedProgramCheckState{}, &LoadedProgramCheckState{}
  lint := func(state *LoadedProgramCheckState, engine *Engine) {
    prog.projectCycle = nil
    state.prepareLintCycle(prog, engine, nil)
    defer state.finishLintCycle(prog)
    prog.runCycleOver(engine, []*shimast.SourceFile{prog.sourceFileByPath(other)})
  }

  lint(syntaxState, syntax)
  if prog.checker != nil {
    t.Fatal("a rule that reads no types got a checker built")
  }
  lint(typedState, typed)
  if len(read) != 1 || read[0] == nil || read[0] != prog.checker {
    t.Fatalf("the typed rule read %v, the Program holds %p", read, prog.checker)
  }
  if acquire() != prog || prog.checker != read[0] || len(cache.entries) != 1 {
    t.Fatal("the next verb lost the Program or its checker")
  }

  writeFile(t, main, "import { other } from \"./other\";\nexport const main = other + 1;\n")
  cache.applyChanges([]string{main}, nil)
  lint(typedState, typed)
  if acquire() != prog || len(read) != 1 {
    t.Fatalf("the edit of another file: same Program=%t, typed runs=%d", acquire() == prog, len(read))
  }
  if prog.checker != nil {
    t.Fatal("findings that stand got a checker built")
  }

  const decliningName = "project-test/declines-types"
  declined := 0
  installProjectRuleTestDouble(t, projectRuleTestDouble{name: decliningName, check: func(ctx *publicrule.ProjectContext) {
    if declined++; ctx.Checker != nil {
      t.Error("a project rule that declines the checker got one")
    }
  }})
  declining := registeredProjectRules[decliningName]
  declining.declinesTypeChecker = true
  registeredProjectRules[decliningName] = declining
  acquire().runProjectCycle(NewEngine(RuleConfig{decliningName: SeverityError}))
  if declined != 1 || prog.checker != nil {
    t.Fatalf("the declining rule ran %d times and the Program holds the checker %p", declined, prog.checker)
  }

  const projectName = "project-test/reads-types"
  var projects []*shimchecker.Checker
  installProjectRuleTestDouble(t, projectRuleTestDouble{name: projectName, check: func(ctx *publicrule.ProjectContext) {
    projects = append(projects, ctx.Checker)
  }})
  engine := NewEngine(RuleConfig{projectName: SeverityError})
  for range 2 {
    acquire().runProjectCycle(engine)
  }
  if len(projects) != 2 || projects[0] == nil || projects[0] == read[0] || projects[1] != projects[0] || prog.checker != projects[0] {
    t.Fatalf("the project rule read %v, the Program holds %p, the old generation had %p", projects, prog.checker, read[0])
  }

  writeFile(t, other, "export const other: string = 1;\n")
  prog.applyChange(other)
  generation, checker, diagnostics := prog.tsProgram, prog.ruleChecker(), prog.programDiagnostics()
  restore := prog.rememberGeneration()
  writeFile(t, other, "export const other = 1;\n")
  prog.applyChange(other)
  if len(diagnostics) != 1 || prog.ruleChecker() == checker || len(prog.programDiagnostics()) != 0 {
    t.Fatalf("the update kept what belongs to the generation before: %v, then %v", diagnostics, prog.programDiagnostics())
  }
  restore()
  if prog.tsProgram != generation || prog.checker != checker || prog.diagnosticsOf != generation || !slices.Equal(prog.programDiagnostics(), diagnostics) {
    t.Fatalf("the restored generation answers %v with the checker %p, want %v with %p", prog.programDiagnostics(), prog.checker, diagnostics, checker)
  }
}
