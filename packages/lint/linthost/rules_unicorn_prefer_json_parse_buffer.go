// unicorn/prefer-json-parse-buffer: `JSON.parse` turns its argument into a text
// by itself, so a file that is only parsed need not be read as one:
// `JSON.parse(await fs.readFile(path))` does without the encoding.
//
// The rule reads the argument of `JSON.parse`, through `await` and through
// variables that are set once and read here alone, and reports the encoding when
// it finds `x.readFile(path, "utf8")` or `x.readFileSync(…)`. The name of the
// method decides, as upstream. Another encoding, and an option beside
// `encoding`, are something the call needs its second argument for.
//
// Upstream drops the argument by a fix. The types of TypeScript let `JSON.parse`
// take a string only, so here it is a suggestion.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-json-parse-buffer.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferJsonParseBuffer struct{}

func (unicornPreferJsonParseBuffer) Name() string { return "unicorn/prefer-json-parse-buffer" }
func (unicornPreferJsonParseBuffer) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferJsonParseBuffer) Check(ctx *Context, node *shimast.Node) {
  callee := stripParens(node.Expression())
  if len(node.Arguments()) != 1 || node.AsCallExpression().QuestionDotToken != nil ||
    callee.Kind != shimast.KindPropertyAccessExpression || callee.AsPropertyAccessExpression().QuestionDotToken != nil ||
    identifierText(callee.Name()) != "parse" || !readsBareGlobal(ctx, callee.Expression(), "JSON") {
    return
  }
  read := unicornSoleSourceOf(ctx, node.Arguments()[0])
  if read == nil || read.Kind != shimast.KindCallExpression || read.AsCallExpression().QuestionDotToken != nil {
    return
  }
  arguments := read.Arguments()
  method, ok := referenceMemberParts(stripParens(read.Expression()))
  if !ok || method.optional || method.private || len(arguments) != 2 || arguments[0].Kind == shimast.KindSpreadElement {
    return
  }
  name := ""
  if method.staticKey != nil {
    name = *method.staticKey
  } else {
    name, _, _ = constantValue(ctx, method.dynamicKey)
  }
  if name != "readFile" && name != "readFileSync" || !unicornIsUTF8(ctx, arguments[1]) {
    return
  }
  ctx.ReportSuggestion(arguments[1], "Prefer reading the JSON file as a buffer.", "Read the file without an encoding.",
    TextEdit{Pos: arguments[0].End(), End: arguments[1].End()})
}

// unicornSoleSourceOf returns the expression that gives node its value, through
// `await` and through each variable that is set once and read once, or nil.
func unicornSoleSourceOf(ctx *Context, node *shimast.Node) *shimast.Node {
  scopes := lexicalScopesOf(ctx, node)
  for {
    node = stripParens(node)
    if node == nil {
      return nil
    }
    if node.Kind == shimast.KindAwaitExpression {
      node = node.Expression()
      continue
    }
    if node.Kind != shimast.KindIdentifier {
      return node
    }
    binding := scopes.bindingOf(node)
    if binding == nil || binding.declaration.Kind != shimast.KindVariableDeclaration || binding.declaration.Name() != binding.name ||
      binding.declaration.Parent.Parent.ModifierFlags()&shimast.ModifierFlagsExport != 0 || !unicornIsNamedOnce(ctx, binding, node) {
      return nil
    }
    node = binding.declaration.Initializer()
  }
}

// unicornIsNamedOnce reports whether read is the one place that names binding
// beside its declaration.
func unicornIsNamedOnce(ctx *Context, binding *lexicalBinding, read *shimast.Node) bool {
  scopes, name, once := lexicalScopesOf(ctx, read), identifierText(read), true
  forEachFileNode(ctx, shimast.KindIdentifier, func(node *shimast.Node) {
    if !once || node == read || node == binding.name || identifierText(node) != name || scopes.bindingOf(node) != binding {
      return
    }
    isDeclaredAgain := node.Parent.Kind == shimast.KindVariableDeclaration && node.Parent.Name() == node
    once = !isDeclaredAgain && !namesValue(node) && node.Parent.Kind != shimast.KindExportSpecifier
  })
  return once
}

// unicornIsUTF8 reports whether node is the encoding UTF-8, as a text or as the
// one member of an options object.
func unicornIsUTF8(ctx *Context, node *shimast.Node) bool {
  if unicornIsUTF8Text(ctx, node) {
    return true
  }
  options := tracedValue(ctx, node)
  if options == nil || options.Kind != shimast.KindObjectLiteralExpression {
    return false
  }
  members := options.AsObjectLiteralExpression().Properties.Nodes
  if len(members) != 1 {
    return false
  }
  member := members[0]
  if member.Kind == shimast.KindSpreadAssignment {
    spread := unwrapReferenceExpression(member.Expression())
    return spread.Kind == shimast.KindObjectLiteralExpression && unicornIsUTF8(ctx, spread)
  }
  key, known := staticPropertyName(member.Name())
  if !known && member.Name().Kind == shimast.KindComputedPropertyName {
    key, _, _ = constantValue(ctx, member.Name().Expression())
  }
  if key != "encoding" {
    return false
  }
  switch member.Kind {
  case shimast.KindPropertyAssignment:
    return unicornIsUTF8Text(ctx, member.Initializer())
  case shimast.KindShorthandPropertyAssignment:
    return unicornIsUTF8Text(ctx, member.Name())
  }
  return false
}

func unicornIsUTF8Text(ctx *Context, node *shimast.Node) bool {
  text, _, _ := constantValue(ctx, node)
  text = strings.ToLower(text)
  return text == "utf8" || text == "utf-8"
}

func init() {
  Register(unicornPreferJsonParseBuffer{})
}
