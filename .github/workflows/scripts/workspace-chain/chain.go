// Package chain applies a project-specific marker during native emit.
package chain

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type plugin struct{}

func (plugin) EmitTransform(context driver.PluginContext) (driver.PluginTransform, error) {
  label, _ := context.Entry.Config["label"].(string)
  return func(ec *shimprinter.EmitContext, sf *shimast.SourceFile) *shimast.SourceFile {
    var visitor *shimast.NodeVisitor
    visitor = ec.NewNodeVisitor(func(node *shimast.Node) *shimast.Node {
      if node.Kind == shimast.KindStringLiteral && node.Text() == "__CHAIN__" {
        return ec.Factory.NewStringLiteral(label, 0)
      }
      return visitor.VisitEachChild(node)
    })
    return visitor.VisitSourceFile(sf)
  }, nil
}

func init() {
  driver.RegisterPlugin(plugin{})
}
