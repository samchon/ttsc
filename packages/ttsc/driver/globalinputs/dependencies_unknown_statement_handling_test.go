package globalinputs

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestDependenciesUnknownStatementHandling verifies that Dependencies.Of routes
// unhandled top-level script statements to the Unknown callback, stopping
// immediately when Unknown is nil or returns true, and continuing when Unknown
// returns false.
//
//  1. Parse an authored script file containing a top-level if-statement (an
//     unhandled statement kind for Dependencies.Of).
//  2. Run Dependencies.Of with Unknown == nil and require it to return true.
//  3. Run Dependencies.Of with an Unknown callback returning false and then
//     returning true, verifying exact callback invocation counts and return
//     values.
//
// @evidence contracts/testing.md#behavioral-verification Exercises Dependencies.Of directly over a parsed SourceFile containing an unhandled statement kind.
// @evidence contracts/testing.md#independent-expectations Expected stop booleans and callback count follow the documented Unknown-callback contract directly.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes nil Unknown (immediate stop), false-returning Unknown (continues walk), and true-returning Unknown (stops walk).
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test over an in-memory parsed SourceFile with no filesystem I/O or subprocesses.
func TestDependenciesUnknownStatementHandling(t *testing.T) {
  t.Parallel()
  file := shimparser.ParseSourceFile(shimast.SourceFileParseOptions{
    FileName: shimtspath.RootedFilePathFromAbsolute("/project/script.ts"),
    PathKey:  shimtspath.PathKey("/project/script.ts"),
  }, "if (true) {}\n", shimcore.ScriptKindTS)

  if !(&Dependencies{}).Of(file) {
    t.Fatal("Dependencies.Of with nil Unknown did not stop on unhandled statement")
  }

  calls := 0
  depsContinue := &Dependencies{
    Unknown: func(got *shimast.SourceFile) bool {
      calls++
      if got != file {
        t.Errorf("Unknown received unexpected file: %v", got)
      }
      return false
    },
  }
  if depsContinue.Of(file) || calls != 1 {
    t.Fatalf("continue Unknown mismatch: stopped=%v calls=%d", true, calls)
  }

  stopCalls := 0
  depsStop := &Dependencies{
    Unknown: func(*shimast.SourceFile) bool {
      stopCalls++
      return true
    },
  }
  if !depsStop.Of(file) || stopCalls != 1 {
    t.Fatalf("stop Unknown mismatch: stopCalls=%d", stopCalls)
  }
}
