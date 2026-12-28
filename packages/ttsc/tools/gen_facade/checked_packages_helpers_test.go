package main

import (
  "fmt"
  "go/ast"
  "go/parser"
  "go/token"
  "go/types"
  "testing"
)

// facadeImports holds the packages a checked source may import.
type facadeImports map[string]*types.Package

func (imports facadeImports) Import(path string) (*types.Package, error) {
  if path == "unsafe" {
    return types.Unsafe, nil
  }
  if pkg := imports[path]; pkg != nil {
    return pkg, nil
  }
  return nil, fmt.Errorf("unexpected facade import %q", path)
}

// check type-checks source as the package at path and admits its import.
func (imports facadeImports) check(t *testing.T, path, source string) *types.Package {
  t.Helper()
  fset := token.NewFileSet()
  file, err := parser.ParseFile(fset, "source.go", source, 0)
  if err != nil {
    t.Fatal(err)
  }
  pkg, err := (&types.Config{Importer: imports}).Check(path, fset, []*ast.File{file}, nil)
  if err != nil {
    t.Fatalf("%v\n%s", err, source)
  }
  imports[path] = pkg
  return pkg
}
