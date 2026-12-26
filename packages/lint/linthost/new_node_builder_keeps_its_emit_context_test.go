package linthost

import (
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
)

// TestNewNodeBuilderKeepsItsEmitContext verifies that each public builder
// keeps its own context and symbol bindings (#3087, #3378).
//
//  1. Load an abstract and a concrete class and acquire the checker lock.
//  2. Check the abstract flag and the child's extends clause.
//  3. Build names in separate contexts, giving only one a symbol map.
//  4. Look up each emitted identifier in the supplied map.
//
// @evidence contracts/testing.md#behavioral-verification The public AST facade reads the base name. Both public builder constructors receive the same checker and serialize its class symbols.
// @evidence contracts/testing.md#independent-expectations Only Base is abstract. Child extends Base. The caller's map must associate each returned identifier with its original class symbol.
// @evidence contracts/testing.md#distinguishing-cases A class without a base and a builder without the supplied map expose accidental sharing. Two names expose overwritten bindings.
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
  base, child := classSymbol(t, prog, "Base"), classSymbol(t, prog, "Child")
  for _, symbol := range []*shimast.Symbol{base, child} {
    flags := shimchecker.GetDeclarationModifierFlagsFromSymbol(symbol)
    if (flags&shimast.ModifierFlagsAbstract != 0) != (symbol == base) {
      t.Errorf("unexpected modifier flags for %s: %v", symbol.Name(), flags)
    }
  }
  if shimast.GetClassExtendsHeritageElement(base.ValueDeclaration()) != nil {
    t.Fatal("Base has no extends clause")
  }
  extends := shimast.GetClassExtendsHeritageElement(child.ValueDeclaration())
  if extends == nil || shimast.GetHeritageClauseElementName(extends).Text() != "Base" {
    t.Fatal("Child must extend Base")
  }
  first, second := shimprinter.NewEmitContext(), shimprinter.NewEmitContext()
  a := shimchecker.NewNodeBuilder(checker, first)
  b := shimchecker.NewNodeBuilder(checker, second)
  if a == nil || b == nil || a == b || a.EmitContext() != first || b.EmitContext() != second {
    t.Fatal("the builders did not retain their own emit contexts")
  }
  third := shimprinter.NewEmitContext()
  bindings := make(map[*shimast.IdentifierNode]*shimast.Symbol)
  builder := shimchecker.NewNodeBuilderEx(checker, third, bindings)
  if builder == nil || builder.EmitContext() != third {
    t.Fatal("the builder with a symbol map lost its emit context")
  }
  private := a.SymbolToEntityName(base, shimast.SymbolFlagsType, nil, 0, 0, nil)
  parent := builder.SymbolToEntityName(base, shimast.SymbolFlagsType, nil, 0, 0, nil)
  derived := builder.SymbolToEntityName(child, shimast.SymbolFlagsType, nil, 0, 0, nil)
  if private == nil || parent == nil || derived == nil || bindings[private] != nil ||
    bindings[parent] != base || bindings[derived] != child {
    t.Fatal("the caller's map must retain only its own builder's bindings")
  }
}
