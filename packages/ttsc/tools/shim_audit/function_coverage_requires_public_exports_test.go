package main

import (
  "slices"
  "testing"
)

// Verifies that bridge functions remain callable and their result types
// nameable through the public API (#3079, #3474).
//
//  1. Type-check a small upstream package with a constructor and helpers.
//  2. Expose direct and linked functions, inferred and typed function variables
//     and a type alias through an intermediate private name.
//  3. Hide another function in an interface and publish one enum member
//     without an alias for its type.
//  4. Require every missing operation, unnameable result and enum sibling.
//
// @evidence contracts/testing.md#behavioral-verification The scanner and closure analysis produce findings for a temporary bridge and a typed upstream package.
// @evidence contracts/testing.md#independent-expectations Calling a value of type any requires an assertion. Hidden remains unnameable even though a public function returns it. The alias chain names Visible, but a Box[int] alias cannot name Box[string].
// @evidence contracts/testing.md#distinguishing-cases Inferred, explicit and named function types contrast with an interface, private references, a test-only wrapper, a method and a foreign package. A public constant exposes its enum family without making the type nameable.
// @evidence contracts/testing.md#execution-ownership The Go unit parses local source strings and checks types in process without loading modules or starting a compiler command.
func TestFunctionCoverageRequiresPublicExports(t *testing.T) {
  const upstream = `package core
type Group interface { Wait() }
type Hidden struct{}
type Visible struct{}
type Box[T any] struct{ Value T }
type List[T any] []T
type Stage int
const ( First Stage = iota; Last )
func Current() Stage
func NewGroup() Group
func Obtain() *Hidden
func Read(*Visible) *Visible
func StringBox() Box[string]
func Numbers() List[int]
func Forward() int
func Alias() int
func Explicit() int
func Named() int
func Erased() int
func Linked() int
func Private() int
func Used() int
func Method() int
func TestOnly() int
func Foreign() int
func HiddenLink() int
`
  checked := upstreamPackages{}
  checked.check(t, "core", upstream)
  root := t.TempDir()
  writeSource(t, root, "core/shim.go", `package core
import original "github.com/microsoft/TypeScript/tsc/internal/core"
func Forward() int { return original.Forward() }
var Renamed = original.Alias
var Callable func() int = original.Explicit
type Getter func() int
var Named Getter = original.Named
var Erased any = original.Erased
type hiddenResult = original.Hidden
type Different original.Hidden
var privateValue original.Hidden
var Obtain = original.Obtain
type intermediate = original.Visible
func Read(v *PublicName) *PublicName { return original.Read(v) }
type IntBox = original.Box[int]
type Values[T any] = original.List[T]
var StringBox = original.StringBox
var Numbers = original.Numbers
const First = original.First
var Current = original.Current
//go:linkname Public github.com/microsoft/TypeScript/tsc/internal/core.Linked
func Public() int
//go:linkname hidden github.com/microsoft/TypeScript/tsc/internal/core.HiddenLink
func hidden() int
func private() { original.NewGroup().Wait(); original.Private() }
func Other() int { return 1 + original.Used() }
type Local struct{}
func (Local) Method() int { return original.Method() }
`)
  writeSource(t, root, "core/names.go", "package core\ntype PublicName = intermediate\n")
  writeSource(t, root, "core/shim_test.go", `package core
import original "github.com/microsoft/TypeScript/tsc/internal/core"
func TestOnly() int { return original.TestOnly() }
`)
  writeSource(t, root, "compiler/helper.go", `package compiler
import original "github.com/microsoft/TypeScript/tsc/internal/core"
func Foreign() int { return 2 * original.Foreign() }
`)
  surface, err := scanShimReachable(root)
  if err != nil {
    t.Fatal(err)
  }
  exports, _ := surface.enumExports()
  findings, _ := analyze(surface, checked, exports, exports)
  var got []string
  for _, item := range findings {
    got = append(got, findingKey(item))
  }
  want := []string{
    "ENUM|core|Last", "ESCAPE|core|Box", "ESCAPE|core|Group", "ESCAPE|core|Hidden", "ESCAPE|core|Stage",
    "FUNC|core|Erased", "FUNC|core|Foreign", "FUNC|core|HiddenLink",
    "FUNC|core|Method", "FUNC|core|Private", "FUNC|core|TestOnly", "FUNC|core|Used",
  }
  if !slices.Equal(got, want) {
    t.Fatalf("public function gaps = %v, want %v", got, want)
  }
}
