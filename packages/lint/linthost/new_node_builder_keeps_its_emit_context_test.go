package linthost

import (
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
)

// TestNewNodeBuilderKeepsItsEmitContext verifies the public builder and
// declaration modifier queries against checked symbols (samchon/ttsc#3087).
//
//  1. Load an abstract and a concrete class and acquire the checker lock.
//  2. Require the abstract flag only on the first declaration.
//  3. Create two builders and check the emit context held by each.
//
// @evidence contracts/testing.md#behavioral-verification The public checker facade receives actual class symbols and constructs both compiler builders.
// @evidence contracts/testing.md#independent-expectations Only the first class has the authored abstract modifier. Each caller supplied a distinct emit context.
// @evidence contracts/testing.md#distinguishing-cases Name-independent flag queries and two live builders expose accidental shared state.
// @evidence contracts/testing.md#execution-ownership The Go unit owns its source fixture and holds the checker mutex for every operation. No plugin or external command runs.
func TestNewNodeBuilderKeepsItsEmitContext(t *testing.T) {
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"strict":true},"files":["main.ts"]}`)
  writeFile(t, filepath.Join(root, "main.ts"), "abstract class Base {} class Child extends Base {}")
  prog, diags, err := loadFixtureProgram(t, root, loadProgramOptions{})
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected diagnostics: %v", diags)
  }
  defer prog.close()
  checker, mutex := shimchecker.NewChecker(prog.tsProgram, nil)
  if checker == nil || mutex == nil {
    t.Fatal("checker and mutex were not acquired")
  }
  prog.checker = checker
  mutex.Lock()
  defer mutex.Unlock()
  for name, abstract := range map[string]bool{"Base": true, "Child": false} {
    symbol := classSymbol(t, prog, name)
    flags := shimchecker.GetDeclarationModifierFlagsFromSymbol(symbol)
    if (flags&shimast.ModifierFlagsAbstract != 0) != abstract {
      t.Errorf("%s: flags %v, want abstract=%v", name, flags, abstract)
    }
  }
  first, second := shimprinter.NewEmitContext(), shimprinter.NewEmitContext()
  a := shimchecker.NewNodeBuilder(checker, first)
  b := shimchecker.NewNodeBuilder(checker, second)
  if a == nil || b == nil || a == b || a.EmitContext() != first || b.EmitContext() != second {
    t.Error("the builders did not retain their own emit contexts")
  }
}
