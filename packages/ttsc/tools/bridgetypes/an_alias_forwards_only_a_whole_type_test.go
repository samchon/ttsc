package bridgetypes

import (
  "go/ast"
  "go/parser"
  "go/token"
  "go/types"
  "testing"
)

// authoredImport admits the one package that a bridge of this unit imports.
type authoredImport struct{ pkg *types.Package }

func (imported authoredImport) Import(string) (*types.Package, error) { return imported.pkg, nil }

// TestAnAliasForwardsOnlyAWholeType verifies which aliases of a bridge name every
// instance of a type of the compiler.
//
// The generator spells a type through such an alias, and the audit takes the type
// for covered. A narrower alias would yield a facade that does not compile, and a
// missing type that nobody reports (samchon/ttsc#3557).
//
//  1. Check a package with one type for each kind of parameter list.
//  2. Check a bridge with aliases of these types, and ask for each of them.
//
// @evidence contracts/testing.md#behavioral-verification The production rule reads aliases that the Go type checker made from source.
// @evidence contracts/testing.md#independent-expectations Each answer is authored: an argument that the type takes and the alias refuses, or one that the alias has fixed, makes it false.
// @evidence contracts/testing.md#distinguishing-cases Both has two parameters without a constraint, so only their order can refuse Swapped. The constraint of Rows names another parameter, once renamed and once narrowed. Wider has as many parameters as no type of the compiler.
// @evidence contracts/testing.md#execution-ownership The unit checks two sources in memory. It reads no file and starts no process.
func TestAnAliasForwardsOnlyAWholeType(t *testing.T) {
  fset := token.NewFileSet()
  check := func(path, source string, imported *types.Package) *types.Package {
    t.Helper()
    file, err := parser.ParseFile(fset, path+".go", source, 0)
    if err != nil {
      t.Fatal(err)
    }
    pkg, err := (&types.Config{Importer: authoredImport{imported}}).Check(path, fset, []*ast.File{file}, nil)
    if err != nil {
      t.Fatal(err)
    }
    return pkg
  }
  compiler := check("compiler", `package compiler
type Plain int
type List[T any] []T
type Set[T comparable] map[T]bool
type Both[A, B any] struct { First A; Second B }
type Rows[T any, S ~[]T] []S
`, nil)
  bridge := check("bridge", `package bridge
import "compiler"
type Plain = compiler.Plain
type List[T any] = compiler.List[T]
type Set[T comparable] = compiler.Set[T]
type Both[A, B any] = compiler.Both[A, B]
type Rows[E any, A ~[]E] = compiler.Rows[E, A]
type Numbers = compiler.List[int]
type Wider[T, U any] = compiler.List[T]
type Narrower[T comparable] = compiler.List[T]
type Swapped[A, B any] = compiler.Both[B, A]
type Exact[E any, A []E] = compiler.Rows[E, A]
`, compiler)
  for name, whole := range map[string]bool{
    "Plain": true, "List": true, "Set": true, "Both": true, "Rows": true,
    "Numbers": false, "Wider": false, "Narrower": false, "Swapped": false, "Exact": false,
  } {
    alias := bridge.Scope().Lookup(name).Type().(*types.Alias)
    named := alias.Rhs().(*types.Named)
    if got := Forwards(alias, named.TypeParams(), named.TypeArgs()); got != whole {
      t.Errorf("%s forwards every instance of %s: %v, want %v", name, named, got, whole)
    }
  }
}
