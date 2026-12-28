package driver_test

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// numericRewritePlugin is an EmitTransformPlugin that replaces every numeric
// literal `from` with `to`, so a chain of them shows its order in its result.
type numericRewritePlugin struct {
  from string
  to   string
}

func (p *numericRewritePlugin) EmitTransform(_ driver.PluginContext) (driver.PluginTransform, error) {
  from, to := p.from, p.to
  return func(ec *shimprinter.EmitContext, sf *shimast.SourceFile) *shimast.SourceFile {
    var v *shimast.NodeVisitor
    visit := func(n *shimast.Node) *shimast.Node {
      if n != nil && n.Kind == shimast.KindNumericLiteral && n.Text() == from {
        return ec.Factory.NewNumericLiteral(to, 0)
      }
      return v.VisitEachChild(n)
    }
    v = ec.NewNodeVisitor(visit)
    return v.VisitSourceFile(sf)
  }, nil
}

// stringRewriteProgramPlugin is a ProgramPlugin shaped like @ttsc/paths: it
// changes string literals in place, so only an emit that ran it shows them.
type stringRewriteProgramPlugin struct {
  from string
  to   string
}

func (p *stringRewriteProgramPlugin) ApplyProgram(prog *driver.Program, _ driver.PluginContext) error {
  for _, sf := range prog.SourceFiles() {
    rewriteStringLiterals(sf.AsNode(), p.from, p.to)
  }
  return nil
}

func rewriteStringLiterals(node *shimast.Node, from, to string) {
  if node == nil {
    return
  }
  if node.Kind == shimast.KindStringLiteral && node.Text() == from {
    node.AsStringLiteral().Text = to
    node.Flags |= shimast.NodeFlagsSynthesized
    node.Loc = shimcore.UndefinedTextRange()
  }
  node.ForEachChild(func(child *shimast.Node) bool {
    rewriteStringLiterals(child, from, to)
    return false
  })
}
