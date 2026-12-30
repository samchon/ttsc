package main

import (
  "go/types"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/tools/bridgetypes/authoredtypes"
)

// TestFacadeDeclaresEveryForm verifies a facade declares each exported identity
// of its bridge with the bridge's own type, whatever form that type takes.
//
// A facade that lost a direction of a channel, a field tag or a parameter would
// still be valid Go. A released plugin that assigns the function would not build.
//
//  1. Render a bridge that uses every type form of the language, two packages of
//     one name and types that no import path can spell.
//  2. Check the facade, and require each declaration's kind and exact type.
//  3. Render a bridge whose functions were released as variables.
//  4. Prefer an internal type's own bridge, and then its own name.
//  5. Require a failure for each declaration that Go cannot spell.
//
// @evidence contracts/testing.md#behavioral-verification The generator renders authored bridges, and the Go checker types each facade against its bridge.
// @evidence contracts/testing.md#independent-expectations Types are compared by the checker's own identity rule, and kinds, spellings and failures are written in the case.
// @evidence contracts/testing.md#distinguishing-cases Each form appears once with nameable parts and, where it holds others, once with a part no bridge exposes.
// @evidence contracts/testing.md#execution-ownership The Go unit checks sources in memory and runs no command.
func TestFacadeDeclaresEveryForm(t *testing.T) {
  imports := authoredtypes.Packages{}
  imports.Check(t, "io", "package io\ntype Writer interface{ Write(p []byte) (n int, err error) }\n")
  imports.Check(t, "example.com/io", "package io\ntype Pipe struct{}\n")
  imports.Check(t, internalPrefix+"core", `package core
type Kept struct{}
type Hidden struct{}
type Secretive interface{ Tell() }
type Pair[A, B any] struct{ First A; Second B }
`)
  render := func(b bridge, others ...bridge) (string, error) {
    source, _, err := renderFacade(b, newAliasIndex(append([]bridge{b}, others...)))
    return string(source), err
  }

  core := bridge{rel: "core", pkg: imports.Check(t, bridgePrefix+"core", `package core
import (
  other "example.com/io"
  original "github.com/microsoft/TypeScript/tsc/internal/core"
  "io"
  "unsafe"
)
const Limit = 3
var Shared = "shared"
type Kept = original.Kept
type Swapped[B, A any] = original.Pair[A, B]
type Writer = io.Writer
type Own struct{ Size int }
type List[T any] []T
type local struct{}
func hidden(local)
func Address(p unsafe.Pointer) [2]int
func Table(m map[string]*original.Kept) map[Own]List[int]
func Streams(in <-chan int, out chan<- int, both chan int)
func Callback(visit func(Own) error, all ...string) (int, error)
func Shape(v struct { Name string "json:\"name\""; Own })
func Write(w io.Writer, p other.Pipe, v interface{ Close() error; io.Writer })
func SecretKey(m map[original.Hidden]int)
func SecretField(v struct{ Secret original.Hidden })
func SecretEmbedded(v interface{ original.Secretive })
func SecretMethod(v interface{ Read(original.Hidden) })
func SealedMethod(v interface{ seal() })
func SecretRest(all ...original.Hidden)
func SecretArgument(v List[original.Hidden])
func SecretLocal(v *local)
func SecretOrder(v original.Pair[int, string])
`)}
  compiler := bridge{rel: "compiler", pkg: imports.Check(t, bridgePrefix+"compiler", `package compiler
import original "github.com/microsoft/TypeScript/tsc/internal/core"
func OutputPathsFor(name string) (string, error)
func NewCompilerHost(v original.Hidden)
func OtherPathsFor(name string) (string, error)
`)}
  for _, item := range []struct {
    bridge    bridge
    variables []string
    spelled   []string
  }{
    {core, []string{"Shared", "SecretKey", "SecretField", "SecretEmbedded", "SecretMethod", "SealedMethod", "SecretRest", "SecretArgument", "SecretLocal", "SecretOrder"}, []string{
      "const Limit = tsccore.Limit",
      "type Swapped[B any, A any] = tsccore.Swapped[B, A]",
      "return tsccore.Callback(p0, p1...)",
      "exposes (" + bridgePrefix + "core.local).",
      "exposes (unexported interface method seal).",
    }},
    {compiler, []string{"OutputPathsFor", "NewCompilerHost"}, []string{
      "var OutputPathsFor func(string) (string, error) = tsccompiler.OutputPathsFor",
      "var NewCompilerHost = tsccompiler.NewCompilerHost",
      "func OtherPathsFor(p0 string) (string, error) {",
    }},
  } {
    source, err := render(item.bridge)
    if err != nil {
      t.Fatal(err)
    }
    for _, want := range item.spelled {
      if !strings.Contains(source, want) {
        t.Errorf("the facade of %s lacks %q:\n%s", item.bridge.rel, want, source)
      }
    }
    if strings.Contains(source, "hidden") || strings.Contains(source, `"`+internalPrefix) {
      t.Errorf("the facade of %s names a private identity:\n%s", item.bridge.rel, source)
    }
    variables := map[string]bool{}
    for _, name := range item.variables {
      variables[name] = true
    }
    facade := imports.Check(t, facadePrefix+item.bridge.rel, source).Scope()
    scope := item.bridge.pkg.Scope()
    for _, name := range scope.Names() {
      want, got := scope.Lookup(name), facade.Lookup(name)
      if !want.Exported() {
        continue
      }
      if got == nil {
        t.Errorf("the facade of %s lacks %s", item.bridge.rel, name)
        continue
      }
      alias, _ := got.Type().(*types.Alias)
      // Two generic types are never identical: each has its own parameters.
      if generic := alias != nil && alias.TypeParams().Len() > 0; !generic && !types.Identical(got.Type(), want.Type()) {
        t.Errorf("%s.%s has the type %s, want %s", item.bridge.rel, name, got.Type(), want.Type())
      }
      if _, variable := got.(*types.Var); variable != variables[name] {
        t.Errorf("%s.%s is a variable: %v, want %v", item.bridge.rel, name, variable, variables[name])
      }
    }
  }

  imports.Check(t, internalPrefix+"ast", "package ast\ntype Node struct{}\n")
  syntax := bridge{rel: "ast", pkg: imports.Check(t, bridgePrefix+"ast", `package ast
import original "github.com/microsoft/TypeScript/tsc/internal/ast"
type Elem = original.Node
type Node = original.Node
func Own() *original.Node
`)}
  user := bridge{rel: "checker", pkg: imports.Check(t, bridgePrefix+"checker", `package checker
import original "github.com/microsoft/TypeScript/tsc/internal/ast"
type Node = original.Node
func Read() *original.Node
`)}
  for _, item := range []struct {
    bridge, other bridge
    want          string
  }{
    {syntax, user, "func Own() *tscast.Node {"},
    {user, syntax, "func Read() *tscast.Node {"},
  } {
    for _, order := range [][]bridge{{item.bridge, item.other}, {item.other, item.bridge}} {
      source, _, err := renderFacade(item.bridge, newAliasIndex(order))
      if err != nil || !strings.Contains(string(source), item.want) {
        t.Errorf("%s lacks %q (%v):\n%s", item.bridge.rel, item.want, err, source)
      }
    }
  }

  const header = "package compiler\nimport original \"github.com/microsoft/TypeScript/tsc/internal/core\"\nvar _ original.Kept\n"
  for declaration, want := range map[string]string{
    "type Box[T interface{ original.Hidden }] struct{}": "compiler.Box: cannot name " + internalPrefix + "core.Hidden",
    "func Pick[T original.Hidden | int](v T) {}":        "compiler.Pick: cannot name " + internalPrefix + "core.Hidden",
    "func ResolveModuleName[T any](v T) {}":             "compiler.ResolveModuleName: a released function variable cannot be generic",
  } {
    pkg := authoredtypes.Packages{internalPrefix + "core": imports[internalPrefix+"core"]}.Check(t, bridgePrefix+"compiler", header+declaration)
    if source, err := render(bridge{rel: "compiler", pkg: pkg}); err == nil || !strings.Contains(err.Error(), want) {
      t.Errorf("%s: %v, want %q\n%s", declaration, err, want, source)
    }
  }
  if source, err := render(bridge{rel: "bad", pkg: types.NewPackage(bridgePrefix+"bad", "bad-name")}); err == nil || !strings.Contains(err.Error(), "format facade of "+bridgePrefix+"bad") {
    t.Errorf("a package that is no identifier was rendered (%v):\n%s", err, source)
  }
  if spelled, err := (&printer{imports: newImportSet(), index: aliasIndex{}}).typ(types.NewTuple()); err == nil {
    t.Errorf("a list of types was spelled %q", spelled)
  }
}
