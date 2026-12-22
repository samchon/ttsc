// typescript/no-unsafe-argument: passing an `any`-typed value into a
// concretely typed parameter discards every static check the function's
// signature would otherwise enforce. The call still runs, but the value
// flows in unchecked and downstream uses operate on whatever the
// runtime actually supplies. typescript-eslint:
// https://typescript-eslint.io/rules/no-unsafe-argument/
//
// Type-aware. The rule visits calls, `new` and tagged templates, and compares
// each argument with its parameter in the resolved signature, as
// `no-unsafe-assignment` compares a value with its target: `any` may flow into
// `unknown` and `any`, and `Set<any>` is no `Set<string>`. A spread of `any` or
// `any[]` is reported whatever the parameters are.
package linthost

import (
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noUnsafeArgument struct{}

func (noUnsafeArgument) Name() string { return "typescript/no-unsafe-argument" }
func (noUnsafeArgument) NeedsTypeChecker() bool {
  return true
}
func (noUnsafeArgument) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindCallExpression,
    shimast.KindNewExpression,
    shimast.KindTaggedTemplateExpression,
  }
}
func (noUnsafeArgument) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  callee, args, position := noUnsafeArgumentParts(node)
  if callee == nil || len(args) == 0 {
    return
  }
  calleeType := ctx.Checker.GetTypeAtLocation(callee)
  if calleeType == nil || typeIsUnsafeAny(calleeType) {
    // Callee itself is `any` — no-unsafe-call handles that.
    return
  }
  signature := ctx.Checker.GetResolvedSignature(node)
  if signature == nil {
    return
  }
  compare := func(argument *shimast.Node, t *shimchecker.Type) *noUnsafeAssignmentTypePair {
    parameter := floatingPromiseSignatureParameterType(ctx.Checker, signature, position, callee)
    position++
    return noUnsafeAssignmentCompareTypes(ctx.Checker, t, parameter, argument, map[*shimchecker.Type]map[*shimchecker.Type]struct{}{})
  }
  for _, arg := range args {
    value := stripParens(arg)
    if value == nil {
      continue
    }
    if value.Kind == shimast.KindSpreadElement {
      spread := ctx.Checker.GetTypeAtLocation(stripParens(value.AsSpreadElement().Expression))
      if typeIsUnsafeAny(spread) || noUnsafeAssignmentIsAnyArray(ctx.Checker, spread) {
        ctx.Report(arg, "Unsafe spread of an `any` value into the parameters of a call.")
      } else if spread != nil && shimchecker.IsTupleType(spread) {
        unsafe := false
        for _, element := range ctx.Checker.GetTypeArguments(spread) {
          unsafe = compare(nil, element) != nil || unsafe
        }
        if unsafe {
          ctx.Report(arg, "Unsafe spread of a tuple with an `any` value into typed parameters.")
        }
      }
      continue
    }
    pair := compare(value, ctx.Checker.GetTypeAtLocation(value))
    switch {
    case pair == nil:
    case typeIsUnsafeAny(pair.sender):
      ctx.Report(arg, noUnsafeArgumentMessage)
    default:
      ctx.Report(arg, fmt.Sprintf(
        "Unsafe passing of type `%s` to a parameter of type `%s`.",
        ctx.Checker.TypeToString(pair.sender),
        ctx.Checker.TypeToString(pair.receiver),
      ))
    }
  }
}

// noUnsafeArgumentParts returns the callee and the arguments of a call, and the
// parameter that takes the first one. A template tag gets the strings first.
func noUnsafeArgumentParts(node *shimast.Node) (callee *shimast.Node, args []*shimast.Node, position int) {
  switch node.Kind {
  case shimast.KindCallExpression:
    call := node.AsCallExpression()
    if call.Arguments != nil {
      args = call.Arguments.Nodes
    }
    return call.Expression, args, 0
  case shimast.KindNewExpression:
    construction := node.AsNewExpression()
    if construction.Arguments != nil {
      args = construction.Arguments.Nodes
    }
    return construction.Expression, args, 0
  }
  tagged := node.AsTaggedTemplateExpression()
  if tagged.Template == nil || tagged.Template.Kind != shimast.KindTemplateExpression {
    return nil, nil, 0
  }
  for _, span := range tagged.Template.AsTemplateExpression().TemplateSpans.Nodes {
    args = append(args, span.AsTemplateSpan().Expression)
  }
  return tagged.Tag, args, 1
}

const noUnsafeArgumentMessage = "Unsafe passing of a value typed as `any` into a typed parameter. Narrow the value before forwarding it."

func init() {
  Register(noUnsafeArgument{})
}
