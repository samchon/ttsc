package core

import (
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// TestEnsureScriptKindFromFileName verifies the compiler's fallback for unknown extensions.
//
//  1. Supply JSON, JSX and unknown extensions.
//  2. Require the two explicit kinds and the TypeScript fallback.
//
// @evidence contracts/testing.md#behavioral-verification Each rooted filename passes through the bridge.
// @evidence contracts/testing.md#independent-expectations Explicit extensions and the TypeScript default fix the three kinds.
// @evidence contracts/testing.md#distinguishing-cases The unknown extension distinguishes the operation from ordinary extension lookup.
// @evidence contracts/testing.md#execution-ownership All paths are lexical and no disk is consulted.
func TestEnsureScriptKindFromFileName(t *testing.T) {
  for name, want := range map[string]ScriptKind{"/src/a.json": ScriptKindJSON, "/src/b.jsx": ScriptKindJSX, "/src/c.unknown": ScriptKindTS} {
    if got := EnsureScriptKindFromFileName(tspath.RootedFilePathFromAbsolute(name)); got != want {
      t.Errorf("%s: got %v, want %v", name, got, want)
    }
  }
}
