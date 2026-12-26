package main

import (
  "go/token"
  "go/types"
  "slices"
  "strings"
  "testing"
)

// Verifies that facade signatures can use a bridge alias inside a chain
// without borrowing a name that needs unrelated type arguments (#3420).
//
//  1. Expose Table but keep its pointer target and the outer TableRef private.
//  2. Give a separate hidden type a bridge alias with an unused parameter.
//  3. Render ordinary and generic functions in a second bridge.
//
// @evidence contracts/testing.md#behavioral-verification The production alias index and renderer turn authored Go types into facade source and bridge imports.
// @evidence contracts/testing.md#independent-expectations Table is the only exported spelling for the pointer. Naming the separate hidden type as Public would require supplying a type argument.
// @evidence contracts/testing.md#distinguishing-cases An unexposed outer name leads to a usable result and parameter. A generic bridge alias cannot supply a bare name. TestFacadeSpellsInternalTypesThroughBridgeAliases covers a genuinely unnameable generic signature.
// @evidence contracts/testing.md#execution-ownership The generator unit builds three go/types packages in memory and invokes no command.
func TestFacadeFollowsExposedAliasChains(t *testing.T) {
  internal := types.NewPackage(internalPrefix+"ast", "ast")
  handles := bridge{rel: "ast", pkg: types.NewPackage(bridgePrefix+"ast", "ast")}
  api := bridge{rel: "checker", pkg: types.NewPackage(bridgePrefix+"checker", "checker")}
  named := func(name string) *types.Named {
    typ := types.NewNamed(types.NewTypeName(token.NoPos, internal, name, nil), types.NewStruct(nil, nil), nil)
    internal.Scope().Insert(typ.Obj())
    return typ
  }
  alias := func(pkg *types.Package, name string, rhs types.Type) *types.Alias {
    typ := types.NewAlias(types.NewTypeName(token.NoPos, pkg, name, nil), rhs)
    pkg.Scope().Insert(typ.Obj())
    return typ
  }
  parameter := func(pkg *types.Package) []*types.TypeParam {
    return []*types.TypeParam{types.NewTypeParam(types.NewTypeName(token.NoPos, pkg, "T", nil), types.Universe.Lookup("any").Type())}
  }
  table := alias(internal, "Table", types.NewPointer(named("TableData")))
  ref := alias(internal, "TableRef", table)
  alias(handles.pkg, "Table", table)
  hidden := named("Hidden")
  indirect := alias(internal, "InternalAlias", hidden)
  alias(handles.pkg, "Public", indirect).SetTypeParams(parameter(handles.pkg))

  tuple := func(typ types.Type) *types.Tuple {
    return types.NewTuple(types.NewVar(token.NoPos, api.pkg, "", typ))
  }
  add := func(name string, params []*types.TypeParam, input, output types.Type) {
    sig := types.NewSignatureType(nil, nil, params, tuple(input), tuple(output), false)
    api.pkg.Scope().Insert(types.NewFunc(token.NoPos, api.pkg, name, sig))
  }
  add("Read", nil, ref, ref)
  add("Peek", nil, hidden, ref)
  index := newAliasIndex([]bridge{api, handles})
  render := func() string {
    t.Helper()
    source, imports, err := renderFacade(api, index)
    if err != nil {
      t.Fatal(err)
    }
    if !slices.Equal(imports, []string{handles.pkg.Path(), api.pkg.Path()}) {
      t.Errorf("lost the exposed intermediate alias in bridge imports: %v", imports)
    }
    return string(source)
  }
  source := render()
  if !strings.Contains(source, "func Read(p0 tscast.Table) tscast.Table {\n  return tscchecker.Read(p0)\n}") {
    t.Errorf("lost the exposed intermediate alias:\n%s", source)
  }
  if !strings.Contains(source, "var Peek = tscchecker.Peek") {
    t.Errorf("used an uninstantiated alias for Hidden:\n%s", source)
  }
  params := parameter(api.pkg)
  add("Lookup", params, ref, params[0])
  if source := render(); !strings.Contains(source, "func Lookup[T any](p0 tscast.Table) T {\n  return tscchecker.Lookup[T](p0)\n}") {
    t.Errorf("generic alias forwarding:\n%s", source)
  }
}
