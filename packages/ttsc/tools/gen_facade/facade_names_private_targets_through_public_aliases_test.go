package main

import (
  "go/token"
  "go/types"
  "strings"
  "testing"
)

// Verifies that a private compiler name shared by two exported aliases
// cannot prevent a facade from spelling a forwarding function (#3420).
//
//  1. Expose Table and accept its sibling Ref in the bridge.
//  2. Require a typed forwarder through Table for both kinds of target.
//  3. Remove Table and require the fallback for an unnameable signature.
//
// @evidence contracts/testing.md#behavioral-verification Runs the alias index and renderer on two compiler names that share a private type.
// @evidence contracts/testing.md#independent-expectations Table and Ref denote the same Go type. Only Table has an exported bridge name. Without it the facade cannot spell the signature.
// @evidence contracts/testing.md#distinguishing-cases The common target is either a defined type or a pointer alias. A control omits the bridge alias. TestFacadeFollowsExposedAliasChains covers generic forwarding.
// @evidence contracts/testing.md#execution-ownership This Go unit constructs packages in memory and starts no compiler process.
func TestFacadeNamesPrivateTargetsThroughPublicAliases(t *testing.T) {
  internal := types.NewPackage(internalPrefix+"ast", "ast")
  data := types.NewNamed(types.NewTypeName(token.NoPos, internal, "data", nil), types.NewStruct(nil, nil), nil)
  internal.Scope().Insert(data.Obj())
  alias := func(pkg *types.Package, name string, target types.Type) *types.Alias {
    result := types.NewAlias(types.NewTypeName(token.NoPos, pkg, name, nil), target)
    pkg.Scope().Insert(result.Obj())
    return result
  }
  handle := alias(internal, "handle", types.NewPointer(data))
  for _, target := range []types.Type{handle, data} {
    name := "Value"
    if target == handle {
      name = "Pointer"
    }
    table := alias(internal, name+"Table", target)
    ref := alias(internal, name+"Ref", target)
    b := bridge{rel: "ast", pkg: types.NewPackage(bridgePrefix+"ast", "ast")}
    params := types.NewTuple(types.NewVar(token.NoPos, b.pkg, "", ref))
    sig := types.NewSignatureType(nil, nil, nil, params, nil, false)
    b.pkg.Scope().Insert(types.NewFunc(token.NoPos, b.pkg, "Read", sig))
    render := func() string {
      t.Helper()
      source, _, err := renderFacade(b, newAliasIndex([]bridge{b}))
      if err != nil {
        t.Fatal(err)
      }
      return string(source)
    }
    if source := render(); !strings.Contains(source, "var Read = tscast.Read") {
      t.Fatalf("named an unexposed target:\n%s", source)
    }
    alias(b.pkg, "Table", table)
    if source := render(); !strings.Contains(source, "func Read(p0 tscast.Table) {\n  tscast.Read(p0)\n}") {
      t.Fatalf("lost the public spelling of a private alias (%s):\n%s", name, source)
    }
  }
}
