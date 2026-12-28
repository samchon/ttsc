// typescript/no-redundant-type-constituents: some members of a union or an
// intersection have no effect, or leave none to the others. `string | "a"` is
// `string`, `string | any` is `any`, and `string & "a"` is `"a"`.
//
// The rule compares the types that the members resolve to, aliases included. It
// knows the types at the top and at the bottom (`any`, `unknown`, `never`), the
// literals of a primitive type, and the tuples of an array type. A name that
// cannot be resolved acts as `any`. `never` is accepted in the union that a
// function returns, because it tells that the function may throw.
//
// In an intersection, only the keyword `boolean` counts as that type, and an alias
// of it passes, as upstream does.
// https://typescript-eslint.io/rules/no-redundant-type-constituents
package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noRedundantTypeConstituents struct{}

func (noRedundantTypeConstituents) Name() string {
  return "typescript/no-redundant-type-constituents"
}
func (noRedundantTypeConstituents) NeedsTypeChecker() bool { return true }
func (noRedundantTypeConstituents) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindUnionType, shimast.KindIntersectionType}
}
func (noRedundantTypeConstituents) Check(ctx *Context, node *shimast.Node) {
  written := unionOrIntersectionTypes(node)
  members, parts := make([]*shimast.Node, len(written)), make([][]constituentPart, len(written))
  for i, member := range written {
    members[i] = withoutTypeParens(member)
    parts[i] = typeNodeParts(ctx.Checker, members[i])
  }
  if node.Kind == shimast.KindIntersectionType {
    reportTuplesBesideArrays(ctx, members, false)
    reportRedundantInIntersection(ctx, members, parts)
    return
  }
  if !isInTypeParameterConstraint(node) {
    reportTuplesBesideArrays(ctx, members, true)
  }
  reportRedundantInUnion(ctx, node, members, parts)
}

// primitiveNames are the types that have literals.
var primitiveNames = []struct {
  flag, literals shimchecker.TypeFlags
  name           string
}{
  {shimchecker.TypeFlagsBigInt, shimchecker.TypeFlagsBigIntLiteral, "bigint"},
  {shimchecker.TypeFlagsBoolean, shimchecker.TypeFlagsBooleanLiteral, "boolean"},
  {shimchecker.TypeFlagsNumber, shimchecker.TypeFlagsNumberLiteral, "number"},
  {shimchecker.TypeFlagsString, shimchecker.TypeFlagsStringLiteral | shimchecker.TypeFlagsTemplateLiteral, "string"},
}

// constituentPart is one type of a member. Its flags are those of the type, but
// the keyword `boolean` has its own flag alone. The type itself is a union of
// `false` and `true` and has that flag too.
type constituentPart struct {
  *shimchecker.Type
  flags shimchecker.TypeFlags
}

// typeNodeParts returns the types whose union node is. A union that is written
// out keeps its repeated members, and `boolean` stays whole.
func typeNodeParts(checker *shimchecker.Checker, node *shimast.Node) []constituentPart {
  node = withoutTypeParens(node)
  if node.Kind == shimast.KindUnionType {
    var parts []constituentPart
    for _, member := range unionOrIntersectionTypes(node) {
      parts = append(parts, typeNodeParts(checker, member)...)
    }
    return parts
  }
  t := checker.GetTypeAtLocation(node)
  if node.Kind == shimast.KindBooleanKeyword {
    return []constituentPart{{t, shimchecker.TypeFlagsBoolean}}
  }
  if t.Flags()&shimchecker.TypeFlagsBoolean != 0 {
    return []constituentPart{{t, t.Flags()}}
  }
  var parts []constituentPart
  for _, part := range promiseUnionParts(t) {
    parts = append(parts, constituentPart{part, part.Flags()})
  }
  return parts
}

// withoutTypeParens returns the type inside the parentheses around node, and nil
// for no type.
func withoutTypeParens(node *shimast.Node) *shimast.Node {
  for node != nil && node.Kind == shimast.KindParenthesizedType {
    node = node.Type()
  }
  return node
}

// typeNodePlace returns the node that holds node, around its parentheses.
func typeNodePlace(node *shimast.Node) *shimast.Node {
  parent := node.Parent
  for parent.Kind == shimast.KindParenthesizedType {
    parent = parent.Parent
  }
  return parent
}

// constituentName returns the name of a member in a message, and whether its
// type is an error that acts as `any`.
func constituentName(checker *shimchecker.Checker, t *shimchecker.Type) (string, bool) {
  if t.Flags()&shimchecker.TypeFlagsAny != 0 && t.Alias() != nil {
    return shimast.SymbolNameOf(t.Alias().Symbol()), true
  }
  return checker.TypeToString(t), false
}

// reportOverriding reports member for t, a type at the top or at the bottom
// that leaves nothing of the others.
func reportOverriding(ctx *Context, member *shimast.Node, t *shimchecker.Type, container string) {
  name, isError := constituentName(ctx.Checker, t)
  if isError {
    ctx.Report(member, "'"+name+"' is an 'error' type that acts as 'any' and overrides all other types in this "+container+" type.")
    return
  }
  ctx.Report(member, "'"+name+"' overrides all other types in this "+container+" type.")
}

func reportOverridden(ctx *Context, member *shimast.Node, name, container string) {
  ctx.Report(member, "'"+name+"' is overridden by other types in this "+container+" type.")
}

func reportRedundantInUnion(ctx *Context, node *shimast.Node, members []*shimast.Node, parts [][]constituentPart) {
  place := typeNodePlace(node)
  isReturned := shimast.IsFunctionLike(place) && place.Kind != shimast.KindIndexSignature
  var primitives shimchecker.TypeFlags
  for i, member := range members {
    for _, part := range parts[i] {
      switch flags := part.flags; {
      case flags&(shimchecker.TypeFlagsAny|shimchecker.TypeFlagsUnknown) != 0:
        reportOverriding(ctx, member, part.Type, "union")
      case flags&shimchecker.TypeFlagsNever != 0:
        if !isReturned {
          reportOverridden(ctx, member, "never", "union")
        }
      default:
        primitives |= flags
      }
    }
  }
  for i, member := range members {
    for _, primitive := range primitiveNames {
      if primitives&primitive.flag == 0 {
        continue
      }
      if literals := literalNames(ctx.Checker, parts[i], primitive.literals); len(literals) != 0 {
        ctx.Report(member, strings.Join(literals, " | ")+" is overridden by "+primitive.name+" in this union type.")
      }
    }
  }
}

// literalNames returns the names of the parts that are literals of wanted. A
// member of an `enum` is none, because its type has more than its value.
func literalNames(checker *shimchecker.Checker, parts []constituentPart, wanted shimchecker.TypeFlags) []string {
  var names []string
  for _, part := range parts {
    if part.flags&wanted != 0 && part.flags&shimchecker.TypeFlagsEnumLiteral == 0 {
      name, _ := constituentName(checker, part.Type)
      names = append(names, name)
    }
  }
  return names
}

func reportRedundantInIntersection(ctx *Context, members []*shimast.Node, parts [][]constituentPart) {
  var primitives shimchecker.TypeFlags
  hasUnion := false
  for i, member := range members {
    hasUnion = hasUnion || len(parts[i]) > 1
    for _, part := range parts[i] {
      switch flags := part.flags; {
      case flags&(shimchecker.TypeFlagsAny|shimchecker.TypeFlagsNever) != 0:
        reportOverriding(ctx, member, part.Type, "intersection")
      case flags&shimchecker.TypeFlagsUnknown != 0:
        reportOverridden(ctx, member, "unknown", "intersection")
      case flags&shimchecker.TypeFlagsUnion == 0:
        primitives |= flags
      }
    }
  }
  for i, member := range members {
    for _, primitive := range primitiveNames {
      var literals []string
      switch {
      case primitives&primitive.flag == 0:
      case !hasUnion:
        // Each primitive type is reported beside the literals of all members.
        if len(parts[i]) == 1 && parts[i][0].flags == primitive.flag {
          literals = literalNames(ctx.Checker, slices.Concat(parts...), primitive.literals)
        }
      case len(parts[i]) > 1:
        // Beside a union, only a union whose members are all literals is.
        if names := literalNames(ctx.Checker, parts[i], primitive.literals); len(names) == len(parts[i]) {
          literals = names
        }
      }
      if len(literals) != 0 {
        ctx.Report(member, primitive.name+" is overridden by the "+strings.Join(literals, " | ")+" in this intersection type.")
      }
    }
  }
}

// reportTuplesBesideArrays reports the tuples of a union that an array type
// takes in, as `[string]` in `string[] | [string]`, and the array types of an
// intersection that such a tuple narrows. Each element of the tuple has to be
// the element type itself, because a type that is only assignable to it tells
// the reader more.
func reportTuplesBesideArrays(ctx *Context, members []*shimast.Node, isUnion bool) {
  checker := ctx.Checker
  arrays, tuples := make([][]*shimchecker.Type, len(members)), make([][]*shimchecker.Type, len(members))
  for i, member := range members {
    t := checker.GetTypeAtLocation(member)
    parts := []*shimchecker.Type{t}
    if isUnion && t.Flags()&shimchecker.TypeFlagsUnion != 0 || !isUnion && t.Flags()&shimchecker.TypeFlagsIntersection != 0 {
      parts = t.Types()
    }
    for _, part := range parts {
      if shimchecker.IsTupleType(part) {
        tuples[i] = append(tuples[i], part)
      } else if shimchecker.Checker_isArrayType(checker, part) {
        arrays[i] = append(arrays[i], part)
      }
    }
  }
  repeats := func(tuple, array *shimchecker.Type) bool {
    element := checker.GetTypeArguments(array)[0]
    return checker.IsTypeAssignableTo(tuple, array) &&
      !slices.ContainsFunc(checker.GetTypeArguments(tuple), func(own *shimchecker.Type) bool { return own != element })
  }
  mine, others, container, separator := arrays, tuples, "intersection", " & "
  if isUnion {
    mine, others, container, separator = tuples, arrays, "union", " | "
  }
  for i, member := range members {
    var names []string
    for _, part := range mine[i] {
      for j, candidates := range others {
        if i != j && slices.ContainsFunc(candidates, func(other *shimchecker.Type) bool {
          if isUnion {
            return repeats(part, other)
          }
          return repeats(other, part)
        }) {
          names = append(names, checker.TypeToString(part))
          break
        }
      }
    }
    if len(names) != 0 {
      reportOverridden(ctx, member, strings.Join(names, separator), container)
    }
  }
}

// isInTypeParameterConstraint reports whether node belongs to the constraint of
// a type parameter. `T extends unknown[] | []` makes the compiler infer a tuple,
// so the tuple there is not redundant.
func isInTypeParameterConstraint(node *shimast.Node) bool {
  for ; node.Parent != nil; node = node.Parent {
    if node.Parent.Kind == shimast.KindTypeParameter {
      return node.Parent.AsTypeParameterDeclaration().Constraint == node
    }
  }
  return false
}

// unionOrIntersectionTypes returns the constituent type nodes of a union
// or intersection type node, or nil for other shapes.
func unionOrIntersectionTypes(node *shimast.Node) []*shimast.Node {
  switch node.Kind {
  case shimast.KindUnionType:
    return node.AsUnionTypeNode().Types.Nodes
  case shimast.KindIntersectionType:
    return node.AsIntersectionTypeNode().Types.Nodes
  }
  return nil
}

func init() {
  Register(noRedundantTypeConstituents{})
}
