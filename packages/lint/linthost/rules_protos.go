package linthost

import shimast "github.com/microsoft/typescript-go/shim/ast"

// noIterator: accessing `obj.__iterator__` is a non-standard SpiderMonkey-era
// extension that predates `Symbol.iterator`. Modern code should use
// `Symbol.iterator` and the iterable protocol instead.
// https://eslint.org/docs/latest/rules/no-iterator
type noIterator struct{}

func (noIterator) Name() string { return "no-iterator" }
func (noIterator) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression}
}
func (noIterator) Check(ctx *Context, node *shimast.Node) {
  if readsStaticMember(node, "__iterator__") {
    ctx.Report(node, "Reserved name '__iterator__'.")
  }
}

// readsStaticMember reports whether a member access reads the public member
// called key, as `a.key` or as `a["key"]`.
func readsStaticMember(node *shimast.Node, key string) bool {
  member, ok := referenceMemberParts(node)
  return ok && !member.private && member.staticKey != nil && *member.staticKey == key
}

// noProto: `obj.__proto__` access is legacy. Use `Object.getPrototypeOf`
// / `Object.setPrototypeOf`.
// https://eslint.org/docs/latest/rules/no-proto
type noProto struct{}

func (noProto) Name() string { return "no-proto" }
func (noProto) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression}
}
func (noProto) Check(ctx *Context, node *shimast.Node) {
  if readsStaticMember(node, "__proto__") {
    ctx.Report(node, "The '__proto__' property is deprecated.")
  }
}

func init() {
  Register(noIterator{})
  Register(noProto{})
}
