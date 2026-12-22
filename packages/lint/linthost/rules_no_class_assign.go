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
  checkImmutableBindingAssign(ctx, node, []shimast.Kind{
    shimast.KindClassDeclaration,
    shimast.KindClassExpression,
  }, noClassAssignDeclarationName, "class")
}

// checkImmutableBindingAssign rejects writes to bindings introduced by
// declarations of kinds whose name is extracted by declarationName (used by both
// no-class-assign and no-func-assign). Tracking declared names lets the write
// pass skip checker symbol lookups on identifiers that cannot match any target.
func checkImmutableBindingAssign(
  ctx *Context,
  node *shimast.Node,
  kinds []shimast.Kind,
  declarationName func(*shimast.Node) *shimast.Node,
  kindLabel string,
) {
  if ctx == nil || ctx.Checker == nil || node == nil {
    return
  }

  symbols := make(map[*shimast.Symbol]struct{})
  names := make(map[string]struct{})
  forEachFileNodeOf(ctx, kinds, func(child *shimast.Node) {
    name := declarationName(child)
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

  reported := make(map[*shimast.Node]struct{})
  forEachFileNodeOf(ctx, writeKinds, func(child *shimast.Node) {
    for _, target := range writeTargetIdentifiers(child) {
      if _, duplicate := reported[target]; duplicate {
        continue
      }
      text := identifierText(target)
      if _, possible := names[text]; !possible {
        continue
      }
      symbol := canonicalValueSymbol(ctx, target)
      if _, match := symbols[symbol]; !match {
        continue
      }
      reported[target] = struct{}{}
      ctx.Report(target, "'"+text+"' is a "+kindLabel+".")
    }
  })
}

// noClassAssignDeclarationName returns the value-binding name introduced by a
// class declaration or named class expression. Anonymous expressions and
// anonymous default-export declarations introduce no writable local name.
func noClassAssignDeclarationName(node *shimast.Node) *shimast.Node {
  if node == nil {
    return nil
  }
  switch node.Kind {
  case shimast.KindClassDeclaration:
    if declaration := node.AsClassDeclaration(); declaration != nil {
      return declaration.Name()
    }
  case shimast.KindClassExpression:
    if expression := node.AsClassExpression(); expression != nil {
      return expression.Name()
    }
  }
  return nil
}

func init() {
  Register(noClassAssign{})
}
