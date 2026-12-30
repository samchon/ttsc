package compiler

import (
  "testing"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  innercompiler "github.com/microsoft/TypeScript/tsc/internal/compiler"
)

// TestEmitsWholeProgramReadsTheTargetList verifies an emit counts as one of the
// whole Program only when it names no list of targets.
//
// The compiler emits nothing for an empty list. A caller that took it for the
// whole Program would record outputs nobody wrote.
//
//  1. Ask about options without a list, with an empty one and with one file.
//
// @evidence contracts/testing.md#behavioral-verification Calls the exported predicate with the options an emit receives.
// @evidence contracts/testing.md#independent-expectations The three verdicts are literal.
// @evidence contracts/testing.md#distinguishing-cases An empty list has the length of an absent one, and the opposite verdict.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over values.
func TestEmitsWholeProgramReadsTheTargetList(t *testing.T) {
  if !EmitsWholeProgram(innercompiler.EmitOptions{}) {
    t.Error("an emit without targets is not one of the whole Program")
  }
  for _, targets := range [][]*innerast.SourceFile{{}, {{}}} {
    if EmitsWholeProgram(innercompiler.EmitOptions{TargetSourceFiles: targets}) {
      t.Errorf("an emit of %d named files is one of the whole Program", len(targets))
    }
  }
}
