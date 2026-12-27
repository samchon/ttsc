// regex_rewrite_judge.go decides whether the text of a rewritten regular
// expression still means the tree it was printed from.
//
// The transforms of unicorn/better-regex work on a tree, where neighbours cannot
// touch each other. In the text they can: `[\0]1` without its brackets is the
// octal escape `\01`, and `$` five times over is a quantified assertion no engine
// accepts. Rather than teach every transform every neighbour, each rewrite is
// parsed again and compared before it is taken.
package linthost

import (
  "fmt"
  "strings"
)

// regexTextMeans reports whether a `/pattern/flags` literal parses to the tree
// it was printed from. An empty pattern would open a comment.
func regexTextMeans(literal string, tree *regexRegExpNode) bool {
  if strings.HasPrefix(literal, "//") {
    return false
  }
  parsed, err := regexParseLiteral(literal)
  return err == nil && regexMeaning(parsed.Body) == regexMeaning(tree.Body)
}

// regexMeaning writes a tree so that two trees get one text when a regular
// expression can be printed from both.
//
// Unlike regexEqualityKey it ignores how a node was built: an escape that changes
// nothing, a code point no transform kept, and a sequence inside a sequence.
func regexMeaning(node regexNode) string {
  var sb strings.Builder
  regexWriteMeaning(&sb, node)
  return sb.String()
}

func regexWriteMeaning(sb *strings.Builder, node regexNode) {
  switch n := node.(type) {
  case nil:
  case *regexCharNode:
    fmt.Fprintf(sb, "%s%q", n.Kind, n.Value)
  case *regexClassNode:
    fmt.Fprintf(sb, "[%t ", n.Negative)
    for _, e := range n.Expressions {
      regexWriteMeaning(sb, e)
    }
    sb.WriteByte(']')
  case *regexClassRangeNode:
    regexWriteMeaning(sb, n.From)
    sb.WriteByte('-')
    regexWriteMeaning(sb, n.To)
  case *regexAlternativeNode:
    for _, e := range n.Expressions {
      // Without a group, `|` would take the terms beside it along.
      if _, ok := e.(*regexDisjunctionNode); ok {
        sb.WriteByte('<')
        regexWriteMeaning(sb, e)
        sb.WriteByte('>')
        continue
      }
      regexWriteMeaning(sb, e)
    }
  case *regexDisjunctionNode:
    regexWriteMeaning(sb, n.Left)
    sb.WriteByte('|')
    regexWriteMeaning(sb, n.Right)
  case *regexGroupNode:
    fmt.Fprintf(sb, "(%t%q%s ", n.Capturing, n.Name, n.Modifiers)
    regexWriteMeaning(sb, n.Expression)
    sb.WriteByte(')')
  case *regexBackreferenceNode:
    fmt.Fprintf(sb, "\\%d%q", n.Number, n.Reference)
  case *regexRepetitionNode:
    sb.WriteByte('{')
    regexWriteMeaning(sb, n.Expression)
    sb.WriteByte('}')
    from, to, hasTo := regexExtractFromTo(n.Quantifier)
    fmt.Fprintf(sb, "%d,%d,%t,%t", from, to, hasTo, n.Quantifier.Greedy)
  case *regexAssertionNode:
    fmt.Fprintf(sb, "(%s%t ", n.Kind, n.Negative)
    regexWriteMeaning(sb, n.Assertion)
    sb.WriteByte(')')
  case *regexUnicodePropertyNode:
    fmt.Fprintf(sb, "p%t%q%q", n.Negative, n.Name, n.Value)
  case *regexClassSetNode:
    fmt.Fprintf(sb, "v%q", n.Raw)
  }
}

// regexSteps lets a transform run without the steps whose text would mean
// something else. A step is one call of a transform's visitor. The visitors
// change a tree the same way every time, so the number of a step names it.
type regexSteps struct {
  // skipped holds the numbers of the steps to leave out.
  skipped map[int]bool
  // judged is the number of leading steps that earlier runs have judged.
  judged int

  // next numbers the steps of one run, text is what the last judged step left,
  // and failed is the number of the first step to leave out, or -1.
  next   int
  text   string
  failed int
}

// wrap returns visit with every step judged.
func (s *regexSteps) wrap(re *regexRegExpNode, visit func(regexNode, *regexSlot)) func(regexNode, *regexSlot) {
  return func(node regexNode, slot *regexSlot) {
    step := s.next
    s.next++
    if s.failed >= 0 || s.skipped[step] {
      return
    }
    visit(node, slot)
    if step < s.judged {
      return
    }
    if text := regexGenerate(re); text != s.text {
      s.text = text
      if !regexTextMeans(text, re) {
        s.failed = step
      }
    }
  }
}

// regexRunJudged runs one transform on the tree of literal, a text the judge
// accepts, and leaves out only the steps whose text it does not accept.
func regexRunJudged(literal string, run func(*regexRegExpNode)) (*regexRegExpNode, error) {
  steps := &regexSteps{skipped: map[int]bool{}}
  for {
    tree, err := regexParseLiteral(literal)
    if err != nil {
      return nil, err
    }
    steps.next, steps.text, steps.failed = 0, literal, -1
    tree.steps = steps
    run(tree)
    tree.steps = nil
    if steps.failed < 0 {
      return tree, nil
    }
    steps.skipped[steps.failed] = true
    steps.judged = steps.failed + 1
  }
}
