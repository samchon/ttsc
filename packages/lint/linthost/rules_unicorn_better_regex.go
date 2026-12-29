// unicorn/better-regex: rewrite regex literals into their shortest
// equivalent form (`[0-9]` -> `\d`, dedupe/sort character classes, collapse
// redundant quantifiers). Two branches mirror the upstream rule:
//
//   - Regex literals (`/[0-9]/`) run the full regexp-tree optimizer port in
//     regex_tree.go + regex_tree_optimizer.go, then report + autofix when the
//     optimized literal differs. Literals carrying the `u` or `v` flag are
//     skipped: regexp-tree does not handle Unicode/Unicode-sets mode well, so
//     upstream (and this port) leave them untouched.
//   - `new RegExp("pattern", "flags")` string constructors run the
//     clean-regexp table port in regex_clean.go and rewrite the string
//     argument in place. Regex-literal arguments (`new RegExp(/[0-9]/)`) are
//     handled by the literal branch on the inner node, not here.
//
// The one option, `sortCharacterClasses` (default true), maps to blacklisting
// regexp-tree's `charClassClassrangesMerge` transform when set to false.
//
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/better-regex.md
package linthost

import (
  "encoding/json"
  "errors"
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

type unicornBetterRegex struct{ optionsRule }

// unicornBetterRegexOptionsCache holds the regexp-tree transforms that the
// options turn off: the merge and sort of class ranges, or none.
var unicornBetterRegexOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (blacklist map[string]bool, err error) {
  sorts := true
  if err := readRuleObject(optionsUnlessNull(raw), map[string]func(json.RawMessage) error{
    "sortCharacterClasses": nullIsAbsent(booleanOption(&sorts)),
  }); err != nil {
    refused := err.(*ruleOptionError)
    switch {
    case refused.unknown:
      return nil, fmt.Errorf("unicorn/better-regex: %w", refused)
    case refused.name == "":
      return nil, fmt.Errorf("unicorn/better-regex options must be an object: %w", refused.cause)
    }
    return nil, errors.New("unicorn/better-regex: sortCharacterClasses must be a boolean")
  }
  if !sorts {
    blacklist = map[string]bool{"charClassClassrangesMerge": true}
  }
  return blacklist, nil
})

func (unicornBetterRegex) Name() string { return "unicorn/better-regex" }
func (unicornBetterRegex) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindRegularExpressionLiteral, shimast.KindNewExpression}
}

func (unicornBetterRegex) ValidateOptions(raw json.RawMessage) error {
  _, err := unicornBetterRegexOptionsCache.get(raw)
  return err
}

func (unicornBetterRegex) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || node == nil {
    return
  }
  switch node.Kind {
  case shimast.KindRegularExpressionLiteral:
    unicornBetterRegexCheckLiteral(ctx, node)
  case shimast.KindNewExpression:
    unicornBetterRegexCheckConstructor(ctx, node)
  }
}

// unicornBetterRegexCheckLiteral optimizes a regex literal and reports when the
// canonical form differs. The autofix replaces the whole literal token, except
// when the literal is the object of a non-optional `.source` / `.toString`
// member access — rewriting there could change a serialized-source consumer's
// expectations, so upstream reports without a fix.
func unicornBetterRegexCheckLiteral(ctx *Context, node *shimast.Node) {
  source := ctx.File.Text()
  start := shimscanner.SkipTrivia(source, node.Pos())
  end := node.End()
  if start < 0 || end > len(source) || start >= end {
    return
  }
  original := source[start:end]
  // regexp-tree mishandles `u` / `v` mode, so upstream skips those flags.
  flags := unicornBetterRegexLiteralFlags(original)
  if containsAnyByte(flags, "uv") {
    return
  }
  blacklist, _ := unicornBetterRegexOptionsCache.getForContext(ctx)
  optimized, err := regexOptimizeLiteral(original, blacklist)
  if err != nil {
    // A literal TypeScript already tokenized should parse, but this port
    // covers a subset of regexp-tree; on any parse gap, decline rather than
    // emit a wrong diagnostic or fix.
    return
  }
  if optimized == original {
    return
  }
  message := fmt.Sprintf("%s can be optimized to %s.", original, optimized)
  if unicornBetterRegexIsSourceOrToString(node) {
    ctx.Report(node, message)
    return
  }
  ctx.ReportFix(node, message, TextEdit{Pos: start, End: end, Text: optimized})
}

// unicornBetterRegexCheckConstructor rewrites a `new RegExp("pattern", "flags")`
// string argument via the clean-regexp table. Only a bare `new RegExp(...)`
// with a string-literal first argument qualifies, whose parentheses the fix
// keeps; a regex-literal argument is left to the literal branch, and
// non-`RegExp` / non-string forms are ignored.
//
// clean-regexp works on the literal's cooked value, so the rewritten pattern is
// re-escaped through the shared escapeString port before it goes back into the
// source, keeping the original quote character. Emitting the cooked bytes
// directly would break the literal the moment the pattern carried a line
// terminator.
func unicornBetterRegexCheckConstructor(ctx *Context, node *shimast.Node) {
  newExpr := node.AsNewExpression()
  if newExpr == nil || !readsBareGlobal(ctx, newExpr.Expression, "RegExp") {
    return
  }
  if newExpr.Arguments == nil || len(newExpr.Arguments.Nodes) < 1 {
    return
  }
  patternNode := stripParens(newExpr.Arguments.Nodes[0])
  if patternNode.Kind != shimast.KindStringLiteral {
    return
  }
  oldPattern := stringLiteralText(patternNode)
  flags := ""
  if len(newExpr.Arguments.Nodes) >= 2 {
    if flagsNode := stripParens(newExpr.Arguments.Nodes[1]); flagsNode.Kind == shimast.KindStringLiteral {
      flags = stringLiteralText(flagsNode)
    }
  }
  newPattern := regexCleanRegexp(oldPattern, flags)
  if oldPattern == newPattern {
    return
  }
  source := ctx.File.Text()
  patternStart := shimscanner.SkipTrivia(source, patternNode.Pos())
  patternEnd := patternNode.End()
  if patternStart < 0 || patternEnd > len(source) || patternStart >= patternEnd {
    return
  }
  quote := source[patternStart]
  replacement := escapeString(newPattern, quote)
  ctx.ReportFix(
    node,
    fmt.Sprintf("%s can be optimized to %s.", oldPattern, newPattern),
    TextEdit{Pos: patternStart, End: patternEnd, Text: replacement},
  )
}

// unicornBetterRegexLiteralFlags returns the flag suffix of a `/pattern/flags`
// literal by locating the closing delimiter outside a character class, the
// same scan the literal parser uses.
func unicornBetterRegexLiteralFlags(literal string) string {
  runes := []rune(literal)
  if len(runes) < 2 || runes[0] != '/' {
    return ""
  }
  inClass := false
  for index := 1; index < len(runes); index++ {
    switch runes[index] {
    case '\\':
      index++
    case '[':
      inClass = true
    case ']':
      inClass = false
    case '/':
      if !inClass {
        return string(runes[index+1:])
      }
    }
  }
  return ""
}

// containsAnyByte reports whether s contains any byte listed in set.
func containsAnyByte(s, set string) bool {
  for index := 0; index < len(s); index++ {
    for j := 0; j < len(set); j++ {
      if s[index] == set[j] {
        return true
      }
    }
  }
  return false
}

// unicornBetterRegexIsSourceOrToString reports whether the regex literal is the
// object of a non-optional, non-computed `.source` or `.toString` member
// access, the one shape upstream reports without attaching a fix. Parentheses
// around the literal change nothing.
func unicornBetterRegexIsSourceOrToString(node *shimast.Node) bool {
  node = skipParents(node)
  parent := node.Parent
  if parent == nil || parent.Kind != shimast.KindPropertyAccessExpression {
    return false
  }
  access := parent.AsPropertyAccessExpression()
  if access == nil || access.Expression != node || access.QuestionDotToken != nil {
    return false
  }
  switch identifierText(access.Name()) {
  case "source", "toString":
    return true
  }
  return false
}

func init() {
  Register(unicornBetterRegex{})
}
