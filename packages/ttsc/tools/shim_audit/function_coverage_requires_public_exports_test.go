package main

import (
  "go/ast"
  "go/parser"
  "go/token"
  "go/types"
  "os"
  "path/filepath"
  "slices"
  "testing"

  "golang.org/x/tools/go/packages"
)

// TestFunctionCoverageRequiresPublicExports verifies that implementation
// references cannot conceal missing bridge functions (samchon/ttsc#3079).
//
//  1. Type-check a small upstream package with a constructor and helpers.
//  2. Expose a wrapper, a function alias and a renamed linked function.
//  3. Reference other functions in private code, a method, an unrelated
//     public operation and a test. Require every missing function or result.
//
// @evidence contracts/testing.md#behavioral-verification The scanner and closure analysis produce findings for a temporary bridge and a typed upstream package.
// @evidence contracts/testing.md#independent-expectations Only Forward, Alias and Linked have public package-level entry points. The hidden constructor returns a type no bridge names.
// @evidence contracts/testing.md#distinguishing-cases The same upstream operations occur in private and exported declarations, a test-only wrapper, a method and a foreign package.
// @evidence contracts/testing.md#execution-ownership The Go unit parses local source strings and checks types in process without loading modules or starting a compiler command.
func TestFunctionCoverageRequiresPublicExports(t *testing.T) {
  const upstream = `package core
type Group interface { Wait() }
func NewGroup() Group
func Forward() int
func Alias() int
func Linked() int
func Private() int
func Used() int
func Method() int
func TestOnly() int
func Foreign() int
func HiddenLink() int
`
  fset := token.NewFileSet()
  file, err := parser.ParseFile(fset, "core.go", upstream, 0)
  if err != nil {
    t.Fatal(err)
  }
  pkg, err := (&types.Config{}).Check(internalPrefix+"core", fset, []*ast.File{file}, nil)
  if err != nil {
    t.Fatal(err)
  }
  root := t.TempDir()
  write := func(dir, name, source string) {
    t.Helper()
    folder := filepath.Join(root, dir)
    if err := os.MkdirAll(folder, 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(filepath.Join(folder, name), []byte(source), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  write("core", "shim.go", `package core
import original "github.com/microsoft/TypeScript/tsc/internal/core"
func Forward() int { return original.Forward() }
var Renamed = original.Alias
//go:linkname Public github.com/microsoft/TypeScript/tsc/internal/core.Linked
func Public() int
//go:linkname hidden github.com/microsoft/TypeScript/tsc/internal/core.HiddenLink
func hidden() int
func private() { original.NewGroup().Wait(); original.Private() }
func Other() int { return 1 + original.Used() }
type Local struct{}
func (Local) Method() int { return original.Method() }
`)
  write("core", "shim_test.go", `package core
import original "github.com/microsoft/TypeScript/tsc/internal/core"
func TestOnly() int { return original.TestOnly() }
`)
  write("compiler", "helper.go", `package compiler
import original "github.com/microsoft/TypeScript/tsc/internal/core"
func Foreign() int { return 2 * original.Foreign() }
`)
  surface, err := scanShimReachable(root)
  if err != nil {
    t.Fatal(err)
  }
  findings, _ := analyze(surface, map[string]*packages.Package{"core": {Types: pkg}}, nil, nil)
  var got []string
  for _, item := range findings {
    got = append(got, findingKey(item))
  }
  want := []string{
    "ESCAPE|core|Group", "FUNC|core|Foreign", "FUNC|core|HiddenLink",
    "FUNC|core|Method", "FUNC|core|Private", "FUNC|core|TestOnly", "FUNC|core|Used",
  }
  if !slices.Equal(got, want) {
    t.Fatalf("public function gaps = %v, want %v", got, want)
  }
}
