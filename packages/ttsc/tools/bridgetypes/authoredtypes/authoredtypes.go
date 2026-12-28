// Package authoredtypes type-checks the sources that a unit of the tools writes
// down, where a tool itself loads packages of the compiler.
package authoredtypes

import (
  "fmt"
  "go/ast"
  "go/parser"
  "go/token"
  "go/types"
  "testing"
)

// Packages holds the packages that a checked source may import, by their path.
type Packages map[string]*types.Package

// Import returns the package of path. A source that names a package nobody has
// checked fails, so a unit cannot depend on a module of the machine.
func (packages Packages) Import(path string) (*types.Package, error) {
  if path == "unsafe" {
    return types.Unsafe, nil
  }
  if pkg := packages[path]; pkg != nil {
    return pkg, nil
  }
  return nil, fmt.Errorf("unexpected import %q", path)
}

// Check type-checks source as the package of path and admits its import. A
// source with an error ends the unit and is printed beside the error.
func (packages Packages) Check(t testing.TB, path, source string) *types.Package {
  t.Helper()
  fset := token.NewFileSet()
  file, err := parser.ParseFile(fset, "source.go", source, 0)
  if err != nil {
    t.Fatalf("%v\n%s", err, source)
  }
  pkg, err := (&types.Config{Importer: packages}).Check(path, fset, []*ast.File{file}, nil)
  if err != nil {
    t.Fatalf("%v\n%s", err, source)
  }
  packages[path] = pkg
  return pkg
}
