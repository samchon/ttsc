// typescript/consistent-generic-constructors: the type arguments of a new object
// may stand in the annotation, as in `const a: Map<string, 1> = new Map()`, or at
// the constructor, as in `const a = new Map<string, 1>()`. One place for all of
// them reads better.
//
// The rule reads variables, properties, and the parameters of functions other
// than arrow functions, as upstream does. It reports type arguments that stand
// only on the side that the option does not want, and the fix moves them. Both
// sides with arguments pass, and so do two different names. The annotation of a
// typed array stays, because the arguments of its constructor say something else.
//
// With `isolatedDeclarations` the compiler asks for the annotation, and nothing is
// reported in favor of the constructor.
// https://typescript-eslint.io/rules/consistent-generic-constructors
package linthost

import (
  "encoding/json"
  "fmt"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

type consistentGenericConstructors struct{ optionsRule }

var consistentGenericConstructorsOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (string, error) {
  if len(raw) == 0 {
    return "constructor", nil
  }
  side := ""
  if err := textOption(&side)(raw); err != nil {
    return "", fmt.Errorf("the option must be %w", err)
  }
  return side, validateOptionChoice("side", side, "constructor", "type-annotation")
})

var typedArrayNames = []string{
  "Float32Array", "Float64Array", "Int16Array", "Int32Array", "Int8Array",
  "Uint16Array", "Uint32Array", "Uint8Array", "Uint8ClampedArray",
}

func (consistentGenericConstructors) Name() string {
  return "typescript/consistent-generic-constructors"
}
func (consistentGenericConstructors) ValidateOptions(raw json.RawMessage) error {
  _, err := consistentGenericConstructorsOptionsCache.get(raw)
  return err
}

// NeedsTypeChecker gives the rule the compiler options, which only a rule with a
// checker may read. It asks for no type.
func (consistentGenericConstructors) NeedsTypeChecker() bool { return true }
func (consistentGenericConstructors) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVariableDeclaration, shimast.KindPropertyDeclaration, shimast.KindParameter}
}
func (consistentGenericConstructors) Check(ctx *Context, node *shimast.Node) {
  side, err := consistentGenericConstructorsOptionsCache.getForContext(ctx)
  value := stripParens(node.Initializer())
  if err != nil || value == nil || value.Kind != shimast.KindNewExpression ||
    node.Kind == shimast.KindParameter && (node.Parent.Kind == shimast.KindArrowFunction || isParameterProperty(node)) {
    return
  }
  created := value.AsNewExpression()
  class := stripParens(created.Expression)
  if class.Kind != shimast.KindIdentifier {
    return
  }
  annotation := node.Type()
  if annotation == nil {
    if side == "type-annotation" && created.TypeArguments != nil {
      ctx.ReportFix(node, "The generic type arguments should be specified as part of the type annotation.",
        typeArgumentsToAnnotation(ctx, node, created)...)
    }
    return
  }
  reference := withoutTypeParens(annotation)
  if side != "constructor" || created.TypeArguments != nil || reference.Kind != shimast.KindTypeReference ||
    ctx.compiler.isolatedDeclarations() {
    return
  }
  typed := reference.AsTypeReferenceNode()
  if typed.TypeArguments == nil || identifierText(typed.TypeName) != identifierText(class) ||
    slices.Contains(typedArrayNames, identifierText(class)) && namesGlobal(ctx, class) {
    return
  }
  ctx.ReportFix(node, "The generic type arguments should be specified as part of the constructor type arguments.",
    typeArgumentsToConstructor(ctx, node, created)...)
}

// typeArgumentsToAnnotation returns the edits that move the type arguments of
// created into a new annotation of node, or nil in a text that the parser had to
// repair.
func typeArgumentsToAnnotation(ctx *Context, node *shimast.Node, created *shimast.NewExpression) []TextEdit {
  if touchesSyntaxError(ctx.File, node) {
    return nil
  }
  source, name := ctx.File.Text(), node.Name().End()
  if node.Kind == shimast.KindPropertyDeclaration {
    if mark := node.AsPropertyDeclaration().PostfixToken; mark != nil {
      name = mark.End()
    }
  }
  start, end := typeArgumentsRange(source, created.TypeArguments)
  return []TextEdit{
    {Pos: name, End: name, Text: ": " + nodeText(ctx.File, stripParens(created.Expression)) + source[start:end]},
    {Pos: start, End: end},
  }
}

// typeArgumentsToConstructor returns the edits that move the type arguments in
// the annotation of node to created, or nil in a text that the parser had to
// repair. The comments of the annotation move with them.
func typeArgumentsToConstructor(ctx *Context, node *shimast.Node, created *shimast.NewExpression) []TextEdit {
  if touchesSyntaxError(ctx.File, node) {
    return nil
  }
  source, annotation := ctx.File.Text(), node.Type()
  arguments := withoutTypeParens(annotation).AsTypeReferenceNode().TypeArguments
  // The type begins right behind its colon.
  colon, class := annotation.Pos()-1, created.Expression.End()
  start, end := typeArgumentsRange(source, arguments)
  text := ""
  for _, comment := range slices.Concat(commentsWithin(source, annotation.Pos(), start), commentsWithin(source, end, annotation.End())) {
    text += comment
    if strings.HasPrefix(comment, "//") {
      text += "\n"
    }
  }
  text += source[start:end]
  if created.Arguments == nil {
    text += "()"
  }
  return []TextEdit{{Pos: colon, End: annotation.End()}, {Pos: class, End: class, Text: text}}
}

// typeArgumentsRange returns where a list of type arguments begins and ends, its
// angle brackets included.
func typeArgumentsRange(source string, arguments *shimast.NodeList) (int, int) {
  return arguments.Pos() - 1, shimscanner.SkipTrivia(source, arguments.End()) + 1
}

// commentsWithin returns the comments between two offsets that enclose nothing
// but names, parentheses and comments.
func commentsWithin(source string, from, to int) []string {
  var comments []string
  for at := from; at < to; {
    at = shimscanner.SkipTriviaEx(source, at, &shimscanner.SkipTriviaOptions{StopAtComments: true})
    switch rest := source[at:]; {
    case at >= to:
    case strings.HasPrefix(rest, "//"):
      comment, _, _ := strings.Cut(rest, "\n")
      comments = append(comments, strings.TrimSuffix(comment, "\r"))
      at += len(comment)
    case strings.HasPrefix(rest, "/*"):
      comment, _, _ := strings.Cut(rest, "*/")
      comments = append(comments, comment+"*/")
      at += len(comment) + len("*/")
    default:
      at++
    }
  }
  return comments
}

func init() {
  Register(consistentGenericConstructors{})
}
