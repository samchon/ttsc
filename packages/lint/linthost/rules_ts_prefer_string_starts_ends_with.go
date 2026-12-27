// typescript/prefer-string-starts-ends-with: prefer
// `str.startsWith(prefix)` / `str.endsWith(suffix)` over the older
// `indexOf` / `lastIndexOf` / anchored-regex shapes:
//
//   - `str.indexOf(p) === 0`                              → startsWith
//   - `str.indexOf(p, str.length - p.length) !== -1`      → endsWith
//   - `str.lastIndexOf(p) === str.length - p.length`      → endsWith
//   - `/^prefix/.test(str)` (a static-prefix regex)       → startsWith
//   - `/suffix$/.test(str)` (a static-suffix regex)       → endsWith
//
// The dedicated methods state the intent directly and avoid the
// off-by-one arithmetic and regex-anchor pitfalls of the older shapes.
// typescript-eslint:
// https://typescript-eslint.io/rules/prefer-string-starts-ends-with/
//
// Type-aware. Without a Checker the rule cannot prove the receiver of
// `indexOf` / `lastIndexOf` (or the argument of `.test(str)`) is a
// `string`, so Context.Checker == nil short-circuits each Check to a
// no-op the way `no-base-to-string` and `prefer-includes` do. `any` /
// `unknown` / `never` are intentionally NOT treated as matching — they
// leak from generic helpers and would explode the false-positive
// volume on user-defined `indexOf` / `test` methods.
package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type preferStringStartsEndsWith struct{}

func (preferStringStartsEndsWith) Name() string {
  return "typescript/prefer-string-starts-ends-with"
}
func (preferStringStartsEndsWith) NeedsTypeChecker() bool {
  return true
}
func (preferStringStartsEndsWith) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindBinaryExpression,
    shimast.KindCallExpression,
  }
}
func (preferStringStartsEndsWith) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  switch node.Kind {
  case shimast.KindBinaryExpression:
    bin := node.AsBinaryExpression()
    if !preferStringStartsEndsWithIsEqualityOp(bin.OperatorToken.Kind) {
      return
    }
    if preferStringStartsEndsWithBinary(ctx, bin.Left, bin.Right) {
      ctx.Report(node, preferStringStartsEndsWithMessage)
      return
    }
    if preferStringStartsEndsWithBinary(ctx, bin.Right, bin.Left) {
      ctx.Report(node, preferStringStartsEndsWithMessage)
    }
  case shimast.KindCallExpression:
    if preferStringStartsEndsWithRegexTest(ctx, node.AsCallExpression()) {
      ctx.Report(node, preferStringStartsEndsWithMessage)
    }
  }
}

const preferStringStartsEndsWithMessage = "Prefer `String#startsWith` / `String#endsWith` over the equivalent `indexOf` / `lastIndexOf` / anchored-regex idioms — clearer and avoids the off-by-one arithmetic."

// preferStringStartsEndsWithIsEqualityOp reports whether `kind` is one
// of the equality tokens the rule cares about. Only `==`, `===`,
// `!=`, `!==` matter: every recognized shape compares two integers
// for equality (or inequality with a sentinel) rather than ordering.
func preferStringStartsEndsWithIsEqualityOp(kind shimast.Kind) bool {
  switch kind {
  case shimast.KindEqualsEqualsToken,
    shimast.KindEqualsEqualsEqualsToken,
    shimast.KindExclamationEqualsToken,
    shimast.KindExclamationEqualsEqualsToken:
    return true
  }
  return false
}

// preferStringStartsEndsWithBinary inspects `call op other` for the
// `indexOf` / `lastIndexOf` shapes. Returns true when the receiver of
// the call is provably string-typed AND the right-hand side matches
// the sentinel of one of the recognized rewrites:
//
//  str.indexOf(p) === 0
//  str.indexOf(p, str.length - p.length) !== -1
//  str.lastIndexOf(p) === str.length - p.length
func preferStringStartsEndsWithBinary(
  ctx *Context,
  callNode, otherNode *shimast.Node,
) bool {
  callNode = stripParens(callNode)
  otherNode = stripParens(otherNode)
  if callNode.Kind != shimast.KindCallExpression {
    return false
  }
  call := callNode.AsCallExpression()
  receiver, method, ok := promisePropertyAccessParts(call.Expression)
  if !ok || method != "indexOf" && method != "lastIndexOf" {
    return false
  }
  args := call.Arguments
  if len(args.Nodes) == 0 || preferStringStartsEndsWithSpreads(args.Nodes) ||
    !preferStringStartsEndsWithHasMethods(ctx, receiver) {
    return false
  }

  switch method {
  case "indexOf":
    // startsWith: `str.indexOf(p) === 0`
    if len(args.Nodes) == 1 {
      return nodeText(ctx.File, otherNode) == "0"
    }
    // endsWith via positional indexOf: the second argument must
    // equal `str.length - arg.length`, and the comparison must be
    // against -1 (the sentinel for "not present at that
    // position").
    if len(args.Nodes) != 2 {
      return false
    }
    return preferStringStartsEndsWithIsLengthMinusLength(ctx, args.Nodes[1], receiver, args.Nodes[0]) &&
      preferStringStartsEndsWithIsMinusOne(otherNode)
  case "lastIndexOf":
    // endsWith: `str.lastIndexOf(p) === str.length - p.length`
    if len(args.Nodes) != 1 {
      return false
    }
    return preferStringStartsEndsWithIsLengthMinusLength(ctx, otherNode, receiver, args.Nodes[0])
  }
  return false
}

// preferStringStartsEndsWithSpreads reports whether one of the arguments is a
// spread, which may stand for any number of them.
func preferStringStartsEndsWithSpreads(args []*shimast.Node) bool {
  return slices.ContainsFunc(args, func(arg *shimast.Node) bool { return arg.Kind == shimast.KindSpreadElement })
}

// preferStringStartsEndsWithRegexTest reports whether `call` is a
// `/^.../.test(str)` or `/...$/.test(str)` invocation on a regex
// literal whose body is a static prefix or suffix — no metacharacters
// other than the anchor and no flags that change the matching
// semantics. The argument to `.test` must be a `string`-typed value;
// without that the call is not equivalent to a startsWith/endsWith
// rewrite (e.g. coercing a non-string regex argument).
func preferStringStartsEndsWithRegexTest(
  ctx *Context,
  call *shimast.CallExpression,
) bool {
  if len(call.Arguments.Nodes) != 1 || preferStringStartsEndsWithSpreads(call.Arguments.Nodes) {
    return false
  }
  receiver, method, ok := promisePropertyAccessParts(call.Expression)
  if !ok || method != "test" {
    return false
  }
  receiver = stripParens(receiver)
  return receiver.Kind == shimast.KindRegularExpressionLiteral &&
    preferStringStartsEndsWithIsAnchoredStaticRegex(nodeText(ctx.File, receiver)) &&
    preferStringStartsEndsWithHasMethods(ctx, stripParens(call.Arguments.Nodes[0]))
}

// preferStringStartsEndsWithIsAnchoredStaticRegex reports whether
// `raw` (the source text of a RegularExpressionLiteral, including the
// surrounding `/`) encodes either `^prefix` or `suffix$` with no
// metacharacters other than the anchor itself, and carries no flags
// that change matching semantics (`i`, `m`, `s`, `u`, `v`). A flag
// like `i` would lower-case both sides, which `startsWith` does not
// do — so the rewrite would change meaning.
func preferStringStartsEndsWithIsAnchoredStaticRegex(raw string) bool {
  if len(raw) < 3 || raw[0] != '/' {
    return false
  }
  closing := strings.LastIndexByte(raw, '/')
  if closing <= 0 {
    return false
  }
  pattern := raw[1:closing]
  flags := raw[closing+1:]
  if pattern == "" {
    return false
  }
  for i := 0; i < len(flags); i++ {
    switch flags[i] {
    case 'g', 'y', 'd':
      // stateful/position flags — fine for `.test` since we
      // only call once
    default:
      return false
    }
  }
  if pattern[0] == '^' {
    return preferStringStartsEndsWithIsStaticString(pattern[1:])
  }
  // A sticky regex matches at index 0 only, so `/x$/y` asks for equality.
  if pattern[len(pattern)-1] == '$' && !strings.Contains(flags, "y") {
    return preferStringStartsEndsWithIsStaticString(pattern[:len(pattern)-1])
  }
  return false
}

// preferStringStartsEndsWithIsStaticString reports whether `pattern`
// is a regex body made up only of literal characters (and accepted
// escape sequences `\.`, `\\`, etc. that represent a single literal
// character). Any metacharacter — `^`, `$`, `*`, `+`, `?`, `(`, `)`,
// `[`, `]`, `{`, `}`, `|`, `.` — disqualifies the body because the
// startsWith/endsWith rewrite would change matching semantics.
func preferStringStartsEndsWithIsStaticString(pattern string) bool {
  if pattern == "" {
    return false
  }
  for i := 0; i < len(pattern); i++ {
    ch := pattern[i]
    if ch == '\\' {
      // Accept only escapes that name a single literal
      // character (`\.`, `\$`, `\^`, `\/`, `\\`, `\(`, `\)`,
      // `\[`, `\]`, `\{`, `\}`, `\|`, `\+`, `\*`, `\?`).
      // Reject character-class shortcuts (`\d`, `\w`, `\s`)
      // and back-references — those would not survive a
      // rewrite to startsWith/endsWith.
      if i+1 >= len(pattern) {
        return false
      }
      next := pattern[i+1]
      switch next {
      case '.', '$', '^', '/', '\\', '(', ')', '[', ']', '{', '}', '|', '+', '*', '?', '-':
        i++
        continue
      }
      return false
    }
    switch ch {
    case '^', '$', '*', '+', '?', '(', ')', '[', ']', '{', '}', '|', '.':
      return false
    }
  }
  return true
}

// preferStringStartsEndsWithIsLengthMinusLength reports whether node is
// `<receiver>.length - <arg>.length`. The rewrite only fires when the call
// site computed the offset that way.
func preferStringStartsEndsWithIsLengthMinusLength(ctx *Context, node, receiver, arg *shimast.Node) bool {
  node = stripParens(node)
  if node.Kind != shimast.KindBinaryExpression {
    return false
  }
  binary := node.AsBinaryExpression()
  isLengthOf := func(length, text *shimast.Node) bool {
    object, name, ok := promisePropertyAccessParts(length)
    if !ok || name != "length" {
      return false
    }
    object, text = stripParens(object), stripParens(text)
    return sameReferenceExpression(object, text) || nodeText(ctx.File, object) == nodeText(ctx.File, text)
  }
  return binary.OperatorToken.Kind == shimast.KindMinusToken &&
    isLengthOf(binary.Left, receiver) && isLengthOf(binary.Right, arg)
}

// preferStringStartsEndsWithIsMinusOne reports whether node is `-1`.
func preferStringStartsEndsWithIsMinusOne(node *shimast.Node) bool {
  if node.Kind != shimast.KindPrefixUnaryExpression {
    return false
  }
  negation := node.AsPrefixUnaryExpression()
  operand := stripParens(negation.Operand)
  return negation.Operator == shimast.KindMinusToken && operand.Kind == shimast.KindNumericLiteral &&
    numericLiteralText(operand) == "1"
}

// preferStringStartsEndsWithHasMethods reports whether node is provably a
// string and the `lib` of the project declares the advised methods. They came
// together, so one of them answers for both.
func preferStringStartsEndsWithHasMethods(ctx *Context, node *shimast.Node) bool {
  t := ctx.Checker.GetTypeAtLocation(node)
  return typeIsString(ctx.Checker, t) && typeDeclares(ctx.Checker, t, "startsWith")
}

func init() {
  Register(preferStringStartsEndsWith{})
}
