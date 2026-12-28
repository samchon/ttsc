package main

import (
  "go/token"
  "go/types"
  "testing"
)

// TestIsReachable covers the structural recursion plus the decisive case: an
// internal named type is reachable only when the shim exposes it.
//
// @evidence contracts/testing.md#behavioral-verification isReachable treats basic types and composites of them as reachable and an internal named type as reachable only after the shim exposes it.
// @evidence contracts/testing.md#independent-expectations The expected booleans follow from the reachability rule the audit documents, using synthetic types.
// @evidence contracts/testing.md#distinguishing-cases The same internal named type is checked unexposed and exposed.
// @evidence contracts/testing.md#execution-ownership TestIsReachable is a Go unit test of the shim_audit tool package: it calls the analysis helper in-process on literal or synthetic type-checker values and starts no Go toolchain run.
func TestIsReachable(t *testing.T) {
  fresh := func() map[types.Type]bool { return map[types.Type]bool{} }
  r := reachable{}

  if !isReachable(types.Typ[types.Int], r, fresh()) {
    t.Error("basic int should be reachable")
  }
  if !isReachable(types.NewPointer(types.NewSlice(types.Typ[types.String])), r, fresh()) {
    t.Error("pointer-to-slice-of-basic should be reachable")
  }

  pkg := types.NewPackage("github.com/microsoft/TypeScript/tsc/internal/checker", "checker")
  obj := types.NewTypeName(token.NoPos, pkg, "Foo", nil)
  named := types.NewNamed(obj, types.NewStruct(nil, nil), nil)
  if isReachable(named, reachable{}, fresh()) {
    t.Error("internal checker.Foo must be UNreachable when the shim does not expose it")
  }
  exposed := reachable{}
  exposed.add("checker", "Foo")
  if !isReachable(named, exposed, fresh()) {
    t.Error("internal checker.Foo must be reachable once the shim exposes it")
  }
  for _, unnamed := range []types.Type{
    types.NewMap(types.NewPointer(named), types.Typ[types.Int]),
    types.NewMap(types.Typ[types.Int], types.NewPointer(named)),
  } {
    if isReachable(unnamed, reachable{}, fresh()) || !isReachable(unnamed, exposed, fresh()) {
      t.Errorf("%s must follow both its key and its element", unnamed)
    }
  }
}
