package main

import (
  "fmt"
  "go/ast"
  "go/parser"
  "go/token"
  "go/types"
  "os"
  "path/filepath"
  "testing"

  "golang.org/x/tools/go/packages"
)

// upstreamPackages holds authored compiler packages by their suffix.
type upstreamPackages map[string]*packages.Package

func (upstream upstreamPackages) Import(path string) (*types.Package, error) {
  for _, pkg := range upstream {
    if pkg.PkgPath == path {
      return pkg.Types, nil
    }
  }
  return nil, fmt.Errorf("unexpected upstream import %q", path)
}

// check type-checks source as the compiler package of suffix.
func (upstream upstreamPackages) check(t *testing.T, suffix, source string) {
  t.Helper()
  fset := token.NewFileSet()
  file, err := parser.ParseFile(fset, "upstream.go", source, 0)
  if err != nil {
    t.Fatal(err)
  }
  pkg, err := (&types.Config{Importer: upstream}).Check(defaultInternalPrefix+suffix, fset, []*ast.File{file}, nil)
  if err != nil {
    t.Fatal(err)
  }
  upstream[suffix] = &packages.Package{PkgPath: defaultInternalPrefix + suffix, Types: pkg}
}

// writeSource writes one file below root and returns its path.
func writeSource(t *testing.T, root, relative, text string) string {
  t.Helper()
  filename := filepath.Join(root, filepath.FromSlash(relative))
  if err := os.MkdirAll(filepath.Dir(filename), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filename, []byte(text), 0o644); err != nil {
    t.Fatal(err)
  }
  return filename
}
