package graph

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// DecoratorArgument is one argument written on a decorator. Literal holds the
// statically-resolved value when the argument is a string or boolean literal
// and is nil otherwise.
//
// @evidence contracts/common.md#principled-implementation An optional literal distinguishes statically read string/boolean values from arguments whose runtime meaning the graph does not evaluate.
// @evidence contracts/common.md#clear-and-simple-design A single payload keeps convention interpretation with the consumer instead of introducing an evaluator in the graph.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The representation contains no convention-specific decorator dispatch or foreign mutation.
// @evidence contracts/common.md#meaningful-documentation Native prose states the supported literal kinds and nil meaning, with documentation-skill spacing before tags.
// @evidenceExclude contracts/performance.md#efficient-algorithms This argument record chooses no computation strategy.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The record does not coordinate computation across consumers.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The consumer owns this data record's lifetime; it owns no resource acquisition or release.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This type declaration describes a data shape only; it opens no file, builds no path and branches on no platform.
type DecoratorArgument struct {
  Literal any
}

// Decorator is a decorator as written on a workspace declaration, captured so a
// consumer can interpret a decorator convention (`@Controller('users')`,
// `@Get(':id')`) without re-parsing source. Target is the id of the graph node
// the decorator is applied to; Pos/End bound the decorator for evidence.
//
// @evidence contracts/common.md#principled-implementation Written decorator identity, ordered arguments and byte spans preserve syntax facts independently of convention semantics.
// @evidence contracts/common.md#clear-and-simple-design One target-associated record separates source facts from the consumer's decorator interpretation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No particular framework or expected decorator answer is encoded in this shape.
// @evidence contracts/common.md#meaningful-documentation The native comment explains target identity, literal interpretation boundaries and source spans under the documentation skill.
// @evidenceExclude contracts/performance.md#efficient-algorithms This declaration represents collected facts rather than selecting a traversal algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Reuse is owned by the graph generation that contains these facts.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The record has no independent cache or handle lifecycle.
// @evidence contracts/portability.md#os-neutral-implementation File and the path-bearing Target preserve reported compiler spelling until dump projection; this record does not resolve native aliases or authenticate physical source identity.
type Decorator struct {
  Target    string
  Name      string
  Arguments []DecoratorArgument
  File      string
  Pos       int
  End       int
}

// collectDecorators records the decorators on each class plus its methods and
// properties, descending into namespace bodies. The decorators of a class
// expression ride on the variable that binds it. It is syntactic: a decorator's
// name and literal arguments are read straight from the AST because a consumer
// keys on the written convention name, not the resolved decorator symbol.
func (g *Graph) collectDecorators(path string, statements []*shimast.Node) {
  for _, statement := range statements {
    switch statement.Kind {
    case shimast.KindClassDeclaration:
      if id := topLevelID(path, statement, NodeClass); id != "" {
        g.nodeDecorators(id, path, statement)
      }
      g.memberDecorators(path, statement)
    case shimast.KindVariableStatement:
      list := statement.AsVariableStatement().DeclarationList
      if list == nil || list.AsVariableDeclarationList().Declarations == nil {
        continue
      }
      for _, binding := range list.AsVariableDeclarationList().Declarations.Nodes {
        if expression := boundClassExpression(binding); expression != nil {
          if id := topLevelID(path, binding, NodeVariable); id != "" {
            g.nodeDecorators(id, path, expression)
          }
          g.memberDecorators(path, expression)
        }
      }
    case shimast.KindModuleDeclaration:
      g.collectDecorators(path, moduleStatements(statement))
    }
  }
}

// memberDecorators records the decorators on the methods and properties of a
// class, attributed to their member nodes.
func (g *Graph) memberDecorators(path string, statement *shimast.Node) {
  for _, member := range classMembers(statement) {
    name := methodName(member.Symbol())
    if name == "" {
      continue
    }
    switch {
    case isMethodMember(member.Kind):
      g.nodeDecorators(nodeID(path, name, NodeMethod), path, member)
    case isPropertyMember(member.Kind):
      g.nodeDecorators(nodeID(path, name, NodeVariable), path, member)
    }
  }
}

// nodeDecorators appends a Decorator fact for every decorator on node, targeting
// the graph node identified by targetID.
func (g *Graph) nodeDecorators(targetID, path string, node *shimast.Node) {
  for _, dec := range node.Decorators() {
    fact := decoratorFact(dec)
    if fact == nil {
      continue
    }
    fact.Target = targetID
    fact.File = path
    g.Decorators = append(g.Decorators, fact)
  }
}

// decoratorFact reads a decorator node into a Decorator, or nil when its
// expression has no recoverable name. `@Get(':id')` yields name "Get" with one
// literal argument; a bare `@Injectable` yields name "Injectable" and no
// arguments.
func decoratorFact(dec *shimast.Node) *Decorator {
  decl := dec.AsDecorator()
  if decl == nil || decl.Expression == nil {
    return nil
  }
  fact := &Decorator{Pos: dec.Pos(), End: dec.End()}
  expr := decl.Expression
  if expr.Kind == shimast.KindCallExpression {
    call := expr.AsCallExpression()
    if call == nil || call.Expression == nil {
      return nil
    }
    fact.Name = shimast.NodeText(call.Expression)
    if call.Arguments != nil {
      for _, arg := range call.Arguments.Nodes {
        fact.Arguments = append(fact.Arguments, decoratorArg(arg))
      }
    }
  } else {
    fact.Name = shimast.NodeText(expr)
  }
  if fact.Name == "" {
    return nil
  }
  return fact
}

// decoratorArg captures one decorator argument. Only string and boolean
// literals resolve to a Literal, the values a consumer can use directly.
func decoratorArg(arg *shimast.Node) DecoratorArgument {
  out := DecoratorArgument{}
  switch arg.Kind {
  case shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral:
    out.Literal = arg.Text()
  case shimast.KindTrueKeyword:
    out.Literal = true
  case shimast.KindFalseKeyword:
    out.Literal = false
  }
  return out
}
