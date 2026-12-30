// noClassAssign rejects writes to bindings introduced by class declarations
// and named class expressions. It follows checker symbols instead of names,
// so references inside the class and in its surrounding scope resolve while
// parameter, catch, block, and sibling-scope shadows remain independent.
// https://eslint.org/docs/latest/rules/no-class-assign
package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

type noClassAssign struct{}

func (noClassAssign) Name() string           { return "no-class-assign" }
func (noClassAssign) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindSourceFile} }
func (noClassAssign) NeedsTypeChecker() bool { return true }
func (noClassAssign) Check(ctx *Context, node *shimast.Node) {
  checkImmutableBindingAssign(ctx, []shimast.Kind{
    shimast.KindClassDeclaration,
    shimast.KindClassExpression,
  }, "class")
}

// checkImmutableBindingAssign rejects writes to bindings introduced by
// declarations of kinds (used by both no-class-assign and no-func-assign).
// Tracking declared names lets the write pass skip checker symbol lookups on
// identifiers that cannot match any target.
func checkImmutableBindingAssign(
  ctx *Context,
  kinds []shimast.Kind,
  kindLabel string,
) {
  symbols := make(map[*shimast.Symbol]struct{})
  names := make(map[string]struct{})
  forEachFileNodeOf(ctx, kinds, func(child *shimast.Node) {
    name := child.Name()
    if name == nil {
      return
    }
    symbol := canonicalValueSymbol(ctx, name)
    if symbol != nil {
      symbols[symbol] = struct{}{}
      if text := identifierText(name); text != "" {
        names[text] = struct{}{}
      }
    }
  })
  if len(symbols) == 0 {
    return
  }

  forEachFileNodeOf(ctx, writeKinds, func(child *shimast.Node) {
    for _, target := range writeTargetIdentifiers(child) {
      text := identifierText(target)
      if _, possible := names[text]; !possible {
        continue
      }
      symbol := canonicalValueSymbol(ctx, target)
      if _, match := symbols[symbol]; !match {
        continue
      }
      ctx.Report(target, "'"+text+"' is a "+kindLabel+".")
    }
  })
}

func init() {
  Register(noClassAssign{})
}
