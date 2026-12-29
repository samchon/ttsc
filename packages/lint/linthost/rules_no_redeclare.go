package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// noRedeclare: reject declaring the same binding more than once in the
// same scope. The second declaration silently overwrites the first;
// shadowing the binding in a nested scope is left alone because the
// inner declaration introduces a fresh binding.
// https://eslint.org/docs/latest/rules/no-redeclare
//
// Each visited scope (source file, module block, or block) builds a
// `name -> first node` map by walking only the immediate statement
// list — nested blocks introduce their own scopes and are processed by
// a separate visit. The exception is `var`: it hoists to the nearest
// function-like container, namespace or class static block, so the visit
// of such a scope also descends past inner blocks to pull in every nested
// `var`. Function overload signatures share the implementation's name
// by design and are skipped, mirroring ESLint's behavior.
type noRedeclare struct{}

func (noRedeclare) Name() string { return "no-redeclare" }
func (noRedeclare) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile, shimast.KindModuleBlock, shimast.KindBlock}
}
func (noRedeclare) Check(ctx *Context, node *shimast.Node) {
  statements := parentStatements(node)
  if statements == nil {
    return
  }
  isFunctionScope := isFunctionScopeContainer(node)
  seen := map[string]*shimast.Node{}

  report := func(name string, declNode *shimast.Node) {
    if prior, exists := seen[name]; exists {
      priorPos, priorEnd := ctx.nodeFindingRange(prior)
      ctx.ReportRelated(declNode, "'"+name+"' is already defined.",
        publicrule.RelatedInformation{
          Pos:     priorPos,
          End:     priorEnd,
          Message: "'" + name + "' was first defined here.",
        })
      return
    }
    seen[name] = declNode
  }

  // A function-body block inherits its parameters as the outermost
  // bindings of the function scope. Pre-seed the seen map so a later
  // `var` or function declaration with the same name reports.
  if isFunctionScope && node.Kind == shimast.KindBlock && node.Parent != nil && isFunctionLikeKind(node.Parent) {
    for _, name := range bindingNamesOf(node.Parent.Parameters()) {
      if name != "" {
        seen[name] = node.Parent
      }
    }
  }

  // The statements are read in source order, so that the later of two
  // declarations reports. In a plain block a `var` belongs to the enclosing
  // function scope and is reported there instead. A function scope (source
  // file, module block, function body) also collects every `var` of the blocks
  // inside a statement, up to the next function-like boundary.
  for _, stmt := range statements {
    if stmt.Kind == shimast.KindVariableStatement && !isFunctionScope &&
      shimast.IsVar(stmt.AsVariableStatement().DeclarationList) {
      continue
    }
    for _, name := range nonAmbientScopeDeclarationNames(stmt) {
      if name != "" {
        report(name, stmt)
      }
    }
    if isFunctionScope && stmt.Kind != shimast.KindVariableStatement {
      collectHoistedVarsInto(stmt, func(name string, declNode *shimast.Node) {
        if name != "" {
          report(name, declNode)
        }
      })
    }
  }
}

// isFunctionScopeContainer reports whether node is a scope into which
// `var` declarations hoist: the source file, a module block, or a
// block that forms the body of a function-like declaration or a class static
// block.
func isFunctionScopeContainer(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindSourceFile, shimast.KindModuleBlock:
    return true
  case shimast.KindBlock:
    return node.Parent != nil && (isFunctionLikeKind(node.Parent) ||
      node.Parent.Kind == shimast.KindClassStaticBlockDeclaration)
  }
  return false
}

// nonAmbientScopeDeclarationNames returns every binding name introduced by a
// concrete top-level statement of a scope. Variable statements contribute all
// their names regardless of `var`/`let`/`const` keyword; function declarations
// with a body and class declarations contribute their own name. Function
// overload signatures (no body) and ambient declarations (`declare ...`) are
// omitted because TypeScript intentionally merges them with concrete
// declarations of the same name.
func nonAmbientScopeDeclarationNames(stmt *shimast.Node) []string {
  if stmt.ModifierFlags()&shimast.ModifierFlagsAmbient != 0 {
    return nil
  }
  switch stmt.Kind {
  case shimast.KindVariableStatement:
    return variableStatementBindingNames(stmt)
  case shimast.KindFunctionDeclaration:
    if stmt.Body() == nil {
      return nil
    }
    if name := identifierText(stmt.Name()); name != "" {
      return []string{name}
    }
  case shimast.KindClassDeclaration:
    if name := identifierText(stmt.Name()); name != "" {
      return []string{name}
    }
  }
  return nil
}

// collectHoistedVarsInto walks every descendant of node up to (but
// not into) a nested function-like boundary, namespace or class static
// block, invoking yield for each name a `var` declares, those inside
// patterns included. Both `var` statements and `for (var i …)`
// declaration lists contribute; the former carries a VariableStatement
// kind so the surrounding statement reports, the latter carries a bare
// VariableDeclarationList so each individual VariableDeclaration node
// reports.
func collectHoistedVarsInto(node *shimast.Node, yield func(string, *shimast.Node)) {
  if isFunctionLikeKind(node) ||
    node.Kind == shimast.KindModuleDeclaration || node.Kind == shimast.KindClassStaticBlockDeclaration {
    return
  }
  if node.Kind == shimast.KindVariableStatement {
    if shimast.IsVar(node.AsVariableStatement().DeclarationList) {
      for _, name := range variableStatementBindingNames(node) {
        yield(name, node)
      }
    }
    return
  }
  if node.Kind == shimast.KindVariableDeclarationList {
    if shimast.IsVar(node) {
      for _, decl := range node.AsVariableDeclarationList().Declarations.Nodes {
        for _, name := range bindingIdentifierNodes(decl.Name()) {
          yield(identifierText(name), decl)
        }
      }
    }
    return
  }
  node.ForEachChild(func(child *shimast.Node) bool {
    collectHoistedVarsInto(child, yield)
    return false
  })
}

func init() {
  Register(noRedeclare{})
}
