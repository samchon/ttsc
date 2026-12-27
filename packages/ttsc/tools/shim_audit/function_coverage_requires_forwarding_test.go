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

// Verifies that a bridge preserves the complete callable signature and
// forwards each argument to the matching operation (#3339, #3474).
//
//  1. Declare compiler operations and reference every one from a bridge.
//  2. Mix direct forwarders with unrelated or partial implementations.
//  3. Require the audit to report each missing operation and hidden result.
//
// @evidence contracts/testing.md#behavioral-verification Runs the bridge scanner and closure analysis on a temporary bridge and typed compiler declarations.
// @evidence contracts/testing.md#independent-expectations Pair, Print and Save preserve the signatures and arguments. Narrow excludes valid callers and Widen loses the result type. New returns a type that the bridge cannot name.
// @evidence contracts/testing.md#distinguishing-cases Equal arity catches a count-only check. Aliases and parameter names preserve identity. Other declarations exercise shadowing, partial calls and grouped, variadic and void forwarding.
// @evidence contracts/testing.md#execution-ownership This Go unit uses the parser and type checker in process with no compiler command or installed host.
func TestFunctionCoverageRequiresForwarding(t *testing.T) {
  const upstream = `package core
type Hidden interface { Read() }
func New() Hidden
func Private() int
func Foreign() int
func Shadow(int) int
func Result() int
func Changed(int) int
func Reordered(int, int) int
func Dropped() int
func Narrow(any) int
func Widen(int) int
func Omitted(...int)
func Pair(int, int) (int, int)
func Print(...int)
func Save()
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
  dir := filepath.Join(root, "core")
  if err := os.Mkdir(dir, 0o755); err != nil {
    t.Fatal(err)
  }
  const bridge = `package core
import original "github.com/microsoft/TypeScript/tsc/internal/core"
import other "github.com/microsoft/TypeScript/tsc/internal/compiler"
func private() { original.New().Read(); original.Private(); original.Foreign(); original.Shadow(1); original.Result() }
func New() int { return 42 }
func Private(s string) string { return s }
func Foreign() int { return other.Foreign() }
type Local int
func (Local) Shadow(Local) int { return 0 }
func (Local) Result() Local { return 0 }
func Shadow(original Local) int { return original.Shadow(original) }
func Result() (original Local) { return original.Result() }
func Changed(x int) int { return original.Changed(x + 1) }
func Reordered(x, y int) int { return original.Reordered(y, x) }
func Dropped() { original.Dropped() }
func Narrow(x int) int { return original.Narrow(x) }
func Widen(x int) any { return original.Widen(x) }
func Omitted() { original.Omitted() }
type Number = int
func Pair(x, y Number) (Number, int) { return (original.Pair)(x, y) }
func Print(xs ...int) { original.Print(xs...) }
func Save() { original.Save() }
`
  if err := os.WriteFile(filepath.Join(dir, "bridge.go"), []byte(bridge), 0o644); err != nil {
    t.Fatal(err)
  }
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
    "ESCAPE|core|Hidden", "FUNC|core|Changed", "FUNC|core|Dropped", "FUNC|core|Foreign",
    "FUNC|core|Narrow", "FUNC|core|Omitted", "FUNC|core|Private", "FUNC|core|Reordered", "FUNC|core|Result",
    "FUNC|core|Shadow", "FUNC|core|Widen",
  }
  if !slices.Equal(got, want) {
    t.Fatalf("missing forwarding gaps = %v, want %v", got, want)
  }
}
