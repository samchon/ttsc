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

// collectDecorators records the decorators on each class of a source plus its
// methods and properties. The decorators of a class expression ride on the
// variable that binds it. It is syntactic: a decorator's name and literal
// arguments are read straight from the AST because a consumer keys on the written
// convention name, not the resolved decorator symbol.
func (g *Graph) collectDecorators(walk *sourceWalk) {
  for _, declaration := range walk.declarations {
    decorated := decoratedNode(declaration.node)
    if decorated == nil {
      continue
    }
    for _, dec := range decorated.Decorators() {
      fact := decoratorFact(dec)
      if fact == nil {
        continue
      }
      fact.Target = declaration.id
      fact.File = walk.path
      g.Decorators = append(g.Decorators, fact)
    }
  }
}

// decoratedNode returns the node that carries the decorators of a declaration:
// the class that it is or holds, or the member of a class itself. It is nil for
// any other declaration. The parser also reads a decorator where the language
// has none, as in front of a function or an object's method.
func decoratedNode(declaration *shimast.Node) *shimast.Node {
  if class := classOf(declaration); class != nil {
    return class
  }
  switch declaration.Parent.Kind {
  case shimast.KindClassDeclaration, shimast.KindClassExpression, shimast.KindConstructor:
    return declaration
  }
  return nil
}

// decoratorFact reads a decorator node into a Decorator, or nil when its
// expression has no recoverable name. `@Get(':id')` yields name "Get" with one
// literal argument; a bare `@Injectable` yields name "Injectable" and no
// arguments.
func decoratorFact(dec *shimast.Node) *Decorator {
  fact := &Decorator{Pos: dec.Pos(), End: dec.End()}
  expr := dec.AsDecorator().Expression
  if expr.Kind == shimast.KindCallExpression {
    call := expr.AsCallExpression()
    fact.Name = shimast.NodeText(call.Expression)
    for _, arg := range call.Arguments.Nodes {
      fact.Arguments = append(fact.Arguments, decoratorArg(arg))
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
