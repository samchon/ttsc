package ast

import (
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/parser"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// TestDynamicImportCallback verifies the call and its argument survive an
// Expression alias in a callback signature (samchon/ttsc#3378).
//
//  1. Parse a computed import followed by two literal imports.
//  2. Stop on the first literal and check both callback arguments.
//  3. Allow computed imports and visit every call in source order.
//
// @evidence contracts/testing.md#behavioral-verification The bridge performs both traversals and invokes a caller-supplied callback.
// @evidence contracts/testing.md#independent-expectations The authored source fixes the argument texts and their order. Parent links identify each containing call.
// @evidence contracts/testing.md#distinguishing-cases The first literal is neither the first nor the last call, exposing incorrect filtering and ignored stop requests.
// @evidence contracts/testing.md#execution-ownership The Go unit parses a string without filesystem or host setup.
func TestDynamicImportCallback(t *testing.T) {
  options := SourceFileParseOptions{FileName: tspath.RootedFilePathFromAbsolute("/main.ts"), PathKey: "/main.ts"}
  file := parser.ParseSourceFile(options, `import(path); import("left"); import("right");`, core.ScriptKindTS)
  var names []string
  stopped := ForEachDynamicImportOrRequireCall(file, false, true, func(call *Node, argument *Expression) bool {
    if argument.Parent != call || call.Kind != KindCallExpression {
      t.Fatal("callback did not receive the enclosing call")
    }
    names = append(names, argument.Text())
    return true
  })
  if !stopped || !slices.Equal(names, []string{"left"}) {
    t.Fatalf("literal-only traversal stopped=%v names=%v", stopped, names)
  }
  names = nil
  stopped = ForEachDynamicImportOrRequireCall(file, false, false, func(call *Node, argument *Expression) bool {
    names = append(names, argument.Text())
    return false
  })
  if stopped || !slices.Equal(names, []string{"path", "left", "right"}) {
    t.Fatalf("full traversal stopped=%v names=%v", stopped, names)
  }
}
