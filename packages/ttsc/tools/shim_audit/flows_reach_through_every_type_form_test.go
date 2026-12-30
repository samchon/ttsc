package main

import (
  "go/parser"
  "go/token"
  "slices"
  "strings"
  "testing"

  "golang.org/x/tools/go/packages"
)

// TestFlowsReachThroughEveryTypeForm verifies the audit finds a compiler object
// inside every form of type, in bridge sources and in compiler methods.
//
// An object that a plugin must supply inside a map or a channel is as
// unobtainable as a plain one. A form the audit does not enter hides the gap.
//
//  1. Consume one object through each form of a bridge's source, beside types
//     that belong to no compiler package.
//  2. Consume one object through each form of a compiler method.
//  3. Require each object as a gap, and the types without a name.
//  4. Keep the callable private methods for the demand report.
//  5. Leave a name that leads to no compiler object as it is.
//
// @evidence contracts/testing.md#behavioral-verification Scans authored bridge source and checked compiler types, and evaluates the flows they leave.
// @evidence contracts/testing.md#independent-expectations Each object is named after the form that holds it, and the expected gaps are those names.
// @evidence contracts/testing.md#distinguishing-cases A callback's argument is produced where its result is consumed. Local, foreign and private types leave no gap.
// @evidence contracts/testing.md#execution-ownership The Go unit parses and checks sources in memory. It loads no package and writes no file.
func TestFlowsReachThroughEveryTypeForm(t *testing.T) {
  symbols := func(findings []finding) []string {
    var out []string
    for _, item := range findings {
      out = append(out, item.symbol)
    }
    return out
  }
  file, err := parser.ParseFile(token.NewFileSet(), "bridge.go", `package core
import "io"
import inner "github.com/microsoft/TypeScript/tsc/internal/core"
type Box[T any] struct{}
type Pair[A, B any] struct{}
func Rest(all ...*inner.InRest)
func Table(all map[*inner.InKey]*inner.InValue)
func Stream(all chan *inner.InChannel)
func Paren(one (*inner.InParen))
func One(box Box[*inner.InBox])
func Two(pair Pair[*inner.InFirst, *inner.InSecond])
func (Owner[T]) Index(one *inner.InIndex)
func (*Couple[A, B]) List(one *inner.InList)
func ((Plain)) Wrapped(one *inner.InWrapped)
func Neither(count int, writer *io.Writer, one *inner.private)
`, 0)
  if err != nil {
    t.Fatal(err)
  }
  surface := newProducerSurface()
  defaultTree.scanProducerFile(file, "core", defaultTree.scanLocalFlowDefinitions(file), nil, &surface)
  gaps := evaluateProducerSurface(surface, nil).gaps
  if got, want := symbols(gaps), []string{
    "InBox", "InChannel", "InFirst", "InIndex", "InKey", "InList", "InParen", "InRest", "InSecond", "InValue", "InWrapped",
  }; !slices.Equal(got, want) {
    t.Errorf("the bridge consumes %q, want %q", got, want)
  }
  for symbol, operation := range map[string]string{"InIndex": "core.Owner.Index", "InList": "core.Couple.List", "InRest": "core.Rest"} {
    if !slices.ContainsFunc(gaps, func(gap finding) bool {
      return gap.symbol == symbol && strings.HasPrefix(gap.detail, "consumed by "+operation+" ")
    }) {
      t.Errorf("%s is not consumed by %s: %+v", symbol, operation, gaps)
    }
  }

  upstream := upstreamPackages{}
  upstream.check(t, "core", `package core
type Count = int
type Owner struct { Plain int; Number *int }
type Box[T any] struct{}
type InSlice struct{}
type InArray struct{}
type InKey struct{}
type InValue struct{}
type InChannel struct{}
type InBox struct{}
type FromVisitor struct{}
type ToVisitor struct{}
type Visitor interface { Visit(*FromVisitor) *ToVisitor }
func (*Owner) Slice([]*InSlice)
func (*Owner) Array([2]*InArray)
func (*Owner) Table(map[*InKey]*InValue)
func (*Owner) Stream(chan *InChannel)
func (*Owner) Hold(Box[*InBox])
func (*Owner) Accept(Visitor)
func (*Owner) Quiet()
func (*Owner) read(size int) int
func (*Owner) hide(*InBox)
`)
  exposed := reachable{"core": {"Owner": true, "Count": true}}
  methods := newProducerSurface()
  methods.add(flowProduce, flowType{pkg: "core", name: "Owner"}, "core.NewOwner")
  escaped, pool := addExposedMethodFlow(exposed, upstream, &methods)
  if got, want := symbols(evaluateProducerSurface(methods, nil).gaps), []string{
    "InArray", "InBox", "InChannel", "InKey", "InSlice", "InValue", "ToVisitor",
  }; !slices.Equal(got, want) {
    t.Errorf("the methods consume %q, want %q", got, want)
  }
  if got, want := symbols(dedupe(escaped)), []string{
    "Box", "InArray", "InChannel", "InKey", "InSlice", "InValue", "Visitor",
  }; !slices.Equal(got, want) {
    t.Errorf("the methods name %q, want %q", got, want)
  }
  if want := (finding{"UNEXPORTED", "core", "Owner.read", "(size int) int"}); !slices.Equal(pool, []finding{want}) {
    t.Errorf("the demand pool is %+v, want %+v", pool, want)
  }

  for _, typ := range []flowType{{"core", "Count"}, {"core", "Gone"}, {"gone", "Owner"}} {
    if got := defaultTree.canonicalFlowType(typ, map[string]*packages.Package(upstream)); got != typ {
      t.Errorf("%+v leads to %+v", typ, got)
    }
  }
}
