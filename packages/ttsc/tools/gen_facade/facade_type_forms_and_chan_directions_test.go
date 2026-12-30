package main

import (
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/tools/bridgetypes/authoredtypes"
)

// TestFacadeTypeFormsAndChanDirections verifies that renderFacade spells
// send-only, receive-only, bidirectional channels, tagged structs, and union
// interface constraints accurately.
//
//  1. Type-check a bridge package declaring functions and types using all three
//     channel directions, embedded and tagged struct fields, and tilde union
//     constraints.
//  2. Render the facade and verify every channel direction, struct field tag,
//     and union term appears faithfully in the generated source.
//
// @evidence contracts/testing.md#behavioral-verification Runs renderFacade directly over an authored bridge package exercising channel, struct, and interface union AST branches.
// @evidence contracts/testing.md#independent-expectations Expected Go syntax tokens (chan<-, <-chan, struct tags, ~string | int) are asserted literally against rendered output.
// @evidence contracts/testing.md#distinguishing-cases Covers send-only vs receive-only vs bidirectional channels and tilde vs plain union terms.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test using authoredtypes with zero filesystem writes or subprocesses.
func TestFacadeTypeFormsAndChanDirections(t *testing.T) {
  imports := authoredtypes.Packages{}
  pkg := imports.Check(t, bridgePrefix+"demo", `package demo
type Pair struct {
  Key string `+"`json:\"key\"`"+`
  Val int
}
func SendOnly(ch chan<- int) {}
func RecvOnly(ch <-chan string) {}
func BiDir(ch chan Pair) {}
func Constrained[T ~string | int](v T) T { return v }
func InlineStruct(v struct { Pair; Tag string `+"`json:\"tag\"`"+` }) {}
`)
  source, _, err := renderFacade(bridge{rel: "demo", pkg: pkg}, aliasIndex{})
  if err != nil {
    t.Fatalf("renderFacade failed: %v", err)
  }
  text := string(source)
  for _, want := range []string{
    "chan<- int",
    "<-chan string",
    "chan tscdemo.Pair",
    `~string | int`,
    `"json:\"tag\""`,
  } {
    if !strings.Contains(text, want) {
      t.Errorf("rendered facade missing %q:\n%s", want, text)
    }
  }
}
