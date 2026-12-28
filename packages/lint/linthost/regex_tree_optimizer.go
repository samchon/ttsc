// regex_tree_optimizer.go is a behavioral port of regexp-tree's optimizer —
// the engine behind the upstream unicorn/better-regex rule. Each transform
// below mirrors one module under regexp-tree/src/optimizer/transforms, and
// the pipeline reproduces the upstream driver: run every transform once per
// round, accept a transform's whole-tree mutation only when the regenerated
// literal is not longer, and repeat rounds until a full round changes nothing.
//
// Fidelity notes:
//   - The accept/rollback bookkeeping intentionally replicates the upstream
//     aliasing behavior (a rejected transform that runs after an accepted
//     one in the same round leaves its mutation on the working tree while
//     the accepted snapshot string stays authoritative); see regexOptimize.
//   - Node equality goes through regexEqualityKey, which reproduces the
//     JSON-encoding distinctions upstream equality checks rely on (field
//     presence and construction-site key order), so the same duplicates
//     collapse and the same near-duplicates survive.
//   - Deviations are safety fixes marked "SAFETY:"; each prevents a rewrite
//     that would change what the regex matches. Every accepted text also
//     passes regexTextMeans.
package linthost

import (
  "fmt"
  "math"
  "slices"
  "sort"
  "strings"
  "unicode"
  "unicode/utf16"
  "unicode/utf8"
)

// regexOptimizeLiteral runs the full optimizer over a `/pattern/flags`
// literal string and returns the optimized literal.
//
// A literal with the `u` or `v` flag comes back as it is, as the rule reports
// none, and so does one with modifiers, because the transforms ask the flags of
// the whole literal. So do two kinds whose tree holds one node where the engine
// sees two characters. A character beyond U+FFFF is a pair of code units, which
// `[...]` takes apart and a quantifier does not take together. And a `\c`
// without its letter is a `\` and a `c`, which are two members of a class.
func regexOptimizeLiteral(literal string, blacklist map[string]bool) (string, error) {
  ast, err := regexParseLiteral(literal)
  if err != nil {
    return "", err
  }
  if strings.ContainsAny(ast.Flags, "uv") {
    return literal, nil
  }
  inseparable := strings.ContainsFunc(literal, func(r rune) bool { return r > 0xffff })
  regexWalk(ast, func(node regexNode, _ *regexSlot) {
    if ch, ok := node.(*regexCharNode); ok && ch.Kind == "control" && ch.Value == "\\c" {
      inseparable = true
    }
  })
  if inseparable || regexHasModifiers(ast) || !regexTextMeans(regexGenerate(ast), ast) {
    return literal, nil
  }
  return regexOptimize(ast, blacklist), nil
}

type regexTransform struct {
  name      string
  shouldRun func(*regexRegExpNode) bool
  run       func(*regexRegExpNode)
}

// regexTransformList leaves out charSurrogatePairToSingleUnicode, which needs the
// `u` flag.
var regexTransformList = []regexTransform{
  {name: "charCodeToSimpleChar", run: regexTransformCharCodeToSimple},
  {
    name:      "charCaseInsensitiveLowerCaseTransform",
    shouldRun: func(re *regexRegExpNode) bool { return strings.ContainsRune(re.Flags, 'i') },
    run:       regexTransformCaseInsensitiveLower,
  },
  {name: "charClassRemoveDuplicates", run: regexTransformClassRemoveDuplicates},
  {name: "quantifiersMerge", run: regexTransformQuantifiersMerge},
  {name: "quantifierRangeToSymbol", run: regexTransformQuantifierRangeToSymbol},
  {name: "charClassClassrangesToChars", run: regexTransformClassRangesToChars},
  {name: "charClassToMeta", run: regexTransformClassToMeta},
  {name: "charClassToSingleChar", run: regexTransformClassToSingleChar},
  {name: "charEscapeUnescape", run: regexTransformEscapeUnescape},
  {name: "charClassClassrangesMerge", run: regexTransformClassRangesMerge},
  {name: "disjunctionRemoveDuplicates", run: regexTransformDisjunctionRemoveDuplicates},
  {name: "groupSingleCharsToCharClass", run: regexTransformGroupSingleCharsToClass},
  {name: "removeEmptyGroup", run: regexTransformRemoveEmptyGroup},
  {name: "ungroup", run: regexTransformUngroup},
  {name: "combineRepeatingPatterns", run: regexTransformCombineRepeating},
}

// regexOptimize is the upstream optimizer driver. `result` is the last
// accepted tree and resultStr its snapshot string; `ast` is the working
// tree. After an acceptance both names alias one tree, exactly like the
// upstream TransformResult/ast aliasing, so a later rejection in the same
// round clones the (already mutated) working tree — replicating upstream's
// observable accept/reject sequence rather than an idealized one.
//
// SAFETY: upstream takes any text that is not longer. Here the text must also
// mean the tree. When it does not, the transform runs again on the tree of the
// last accepted text without the steps that caused it, so one bad neighbourhood
// does not hold back the rest of the pattern.
//
// Upstream carries its tree from round to round, and a node that a transform
// built never equals the same node of the parser: `[\d0-9]` ends as `[\d\d]`.
// Here every round reads the text of the one before, so the result is a text the
// rule has nothing left to say about.
func regexOptimize(parsed *regexRegExpNode, blacklist map[string]bool) string {
  result := parsed
  resultStr := regexGenerate(result)
  for {
    prev := resultStr
    ast := regexCloneRegExp(result)
    for _, t := range regexTransformList {
      if blacklist[t.name] {
        continue
      }
      if t.shouldRun != nil && !t.shouldRun(ast) {
        continue
      }
      t.run(ast)
      newStr := regexGenerate(ast)
      if newStr == resultStr {
        continue
      }
      if !regexTextMeans(newStr, ast) {
        ast = regexRunJudged(resultStr, t.run)
        // An accepted text parses.
        result, _ = regexParseLiteral(resultStr)
        newStr = regexGenerate(ast)
      }
      if newStr != resultStr && utf8.RuneCountInString(newStr) <= utf8.RuneCountInString(resultStr) {
        result = ast
        resultStr = newStr
      } else {
        ast = regexCloneRegExp(result)
      }
    }
    if resultStr == prev {
      return resultStr
    }
    result, _ = regexParseLiteral(resultStr)
  }
}

// ---------------------------------------------------------------------------
// Generic pre-order walker
// ---------------------------------------------------------------------------

// regexIterState carries a live list-iteration index that removal/insert
// helpers adjust, mirroring regexp-tree's traversingIndex bookkeeping.
type regexIterState struct {
  i int
}

// regexSlot describes where the currently visited node lives so a visitor
// can replace or remove it, inspect its parent, and mutate siblings.
type regexSlot struct {
  parent regexNode       // enclosing node; the *regexRegExpNode for the body
  list   *[]regexNode    // non-nil when the node is a list element
  index  int             // element index when list != nil, else -1
  iter   *regexIterState // iteration state for the enclosing list walk
  single *regexNode      // non-nil when the node sits in a single-child field
  // rangeFrom/rangeTo point at ClassRange char fields.
  rangeFrom **regexCharNode
  rangeTo   **regexCharNode
}

// inClass reports whether the node is a member of a class or the end of a range.
func (s *regexSlot) inClass() bool {
  switch s.parent.(type) {
  case *regexClassNode, *regexClassRangeNode:
    return true
  }
  return false
}

// get re-reads the node currently in the slot (replacement-aware).
func (s *regexSlot) get() regexNode {
  switch {
  case s.list != nil:
    if s.index >= len(*s.list) {
      return nil // The visitor removed the last element.
    }
    return (*s.list)[s.index]
  case s.single != nil:
    return *s.single
  case s.rangeFrom != nil:
    return *s.rangeFrom
  default:
    return *s.rangeTo
  }
}

// set replaces the node in the slot.
func (s *regexSlot) set(node regexNode) {
  switch {
  case s.list != nil:
    (*s.list)[s.index] = node
  case s.single != nil:
    *s.single = node
  case s.rangeFrom != nil:
    *s.rangeFrom = node.(*regexCharNode)
  default:
    *s.rangeTo = node.(*regexCharNode)
  }
}

// remove deletes the node from its slot: list elements are spliced out
// (adjusting the live iteration index), single-child fields become nil.
func (s *regexSlot) remove() {
  if s.list != nil {
    regexListRemove(s.list, s.iter, s.index)
    return
  }
  *s.single = nil
}

// regexListRemove removes the visited element or the one before it.
func regexListRemove(list *[]regexNode, iter *regexIterState, idx int) {
  *list = append((*list)[:idx], (*list)[idx+1:]...)
  iter.i--
}

// regexWalk visits every node pre-order; children are visited in the same
// property order as regexp-tree's traversal. After the visitor runs, the
// slot is re-read so a replacement's children are the ones descended into.
func regexWalk(re *regexRegExpNode, visit func(node regexNode, slot *regexSlot)) {
  if re.steps != nil {
    visit = re.steps.wrap(re, visit)
  }
  slot := &regexSlot{parent: re, single: &re.Body, index: -1}
  regexWalkSlot(slot, visit)
}

func regexWalkSlot(slot *regexSlot, visit func(node regexNode, slot *regexSlot)) {
  node := slot.get()
  if node == nil {
    return
  }
  visit(node, slot)
  node = slot.get() // replacement-aware re-read
  switch n := node.(type) {
  case *regexAlternativeNode:
    regexWalkList(n, &n.Expressions, visit)
  case *regexClassNode:
    regexWalkList(n, &n.Expressions, visit)
  case *regexDisjunctionNode:
    regexWalkSlot(&regexSlot{parent: n, single: &n.Left, index: -1}, visit)
    regexWalkSlot(&regexSlot{parent: n, single: &n.Right, index: -1}, visit)
  case *regexGroupNode:
    regexWalkSlot(&regexSlot{parent: n, single: &n.Expression, index: -1}, visit)
  case *regexRepetitionNode:
    regexWalkSlot(&regexSlot{parent: n, single: &n.Expression, index: -1}, visit)
    visit(n.Quantifier, &regexSlot{parent: n, index: -1})
  case *regexAssertionNode:
    regexWalkSlot(&regexSlot{parent: n, single: &n.Assertion, index: -1}, visit)
  case *regexClassRangeNode:
    regexWalkSlot(&regexSlot{parent: n, rangeFrom: &n.From, index: -1}, visit)
    regexWalkSlot(&regexSlot{parent: n, rangeTo: &n.To, index: -1}, visit)
  }
}

func regexWalkList(parent regexNode, list *[]regexNode, visit func(node regexNode, slot *regexSlot)) {
  iter := &regexIterState{}
  for iter.i = 0; iter.i < len(*list); iter.i++ {
    slot := &regexSlot{parent: parent, list: list, index: iter.i, iter: iter}
    regexWalkSlot(slot, visit)
  }
}

// ---------------------------------------------------------------------------
// charCodeToSimpleChar
// ---------------------------------------------------------------------------

// a -> a
func regexTransformCharCodeToSimple(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    ch, ok := node.(*regexCharNode)
    if !ok || ch.codePointIsNaN() || ch.Kind == "simple" {
      return
    }
    if cr, isRange := slot.parent.(*regexClassRangeNode); isRange {
      if !regexIsSimpleRange(cr) {
        return
      }
    }
    if ch.CodePoint < 0x20 || ch.CodePoint > 0x7e {
      return
    }
    symbol := string(rune(ch.CodePoint))
    newChar := &regexCharNode{
      Value: symbol, Kind: "simple",
      Symbol: symbol, SymbolState: regexFieldValue,
      CodePoint: ch.CodePoint, CodePointState: regexFieldValue,
      AltKeyOrder: true,
    }
    if regexNeedsEscape(symbol, slot.inClass()) {
      newChar.Escaped = true
      newChar.EscapedState = regexFieldValue
    }
    slot.set(newChar)
  })
}

// regexIsSimpleRange reports whether a range lies within 0-9, a-z, or A-Z.
func regexIsSimpleRange(cr *regexClassRangeNode) bool {
  if cr.From.codePointIsNaN() || cr.To.codePointIsNaN() {
    return false
  }
  from, to := cr.From.CodePoint, cr.To.CodePoint
  within := func(lo, hi int) bool { return from >= lo && from <= hi && to >= lo && to <= hi }
  return within('0', '9') || within('A', 'Z') || within('a', 'z')
}

func regexNeedsEscape(symbol string, inClass bool) bool {
  if inClass {
    return strings.ContainsAny(symbol, "]\\^-")
  }
  return strings.ContainsAny(symbol, "*[()+?^$./\\|{}")
}

// ---------------------------------------------------------------------------
// charCaseInsensitiveLowerCaseTransform
// ---------------------------------------------------------------------------

// /AaBb/i -> /aabb/i
func regexTransformCaseInsensitiveLower(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    switch n := node.(type) {
    case *regexClassRangeNode:
      // Both ends change in one step, as a range with one of them
      // changed holds other characters.
      if regexIsAZClassRange(n) {
        regexLowerChar(n.From)
        regexLowerChar(n.To)
      }
    case *regexCharNode:
      if _, inRange := slot.parent.(*regexClassRangeNode); !inRange {
        regexLowerChar(n)
      }
    }
  })
}

func regexLowerChar(ch *regexCharNode) {
  if ch.codePointIsNaN() {
    return
  }
  if ch.CodePoint >= 0x1000 {
    // Case-insensitive matching without the u flag is unreliable
    // above က in engines; upstream skips those too.
    return
  }
  r := rune(ch.CodePoint)
  lower := unicode.ToLower(r)
  // SAFETY: two characters are equal when their upper cases are. U+0130 (İ)
  // lowers to i and U+03F4 (ϴ) to θ, whose upper cases are other letters.
  if lower == r || unicode.ToUpper(lower) != unicode.ToUpper(r) {
    return
  }
  ch.Value = regexDisplaySymbolAsValue(lower, ch)
  ch.Symbol = string(lower)
  ch.SymbolState = regexFieldValue
  ch.CodePoint = int(lower)
  ch.CodePointState = regexFieldValue
}

func regexIsAZClassRange(cr *regexClassRangeNode) bool {
  if cr.From.codePointIsNaN() || cr.To.codePointIsNaN() {
    return false
  }
  return cr.From.CodePoint >= 'A' && cr.From.CodePoint <= 'Z' &&
    cr.To.CodePoint >= 'A' && cr.To.CodePoint <= 'Z'
}

// regexDisplaySymbolAsValue re-spells a code point in the same escape
// family the original char used.
func regexDisplaySymbolAsValue(r rune, node *regexCharNode) string {
  cp := int(r)
  switch node.Kind {
  case "oct":
    // SAFETY: upstream prints "\0" + octal digits, which misparses for
    // values above 0o77 (the leading 0 caps the legacy octal at three
    // digits). Print the plain legacy octal spelling instead.
    return fmt.Sprintf("\\%o", cp)
  case "hex":
    return fmt.Sprintf("\\x%x", cp)
  case "unicode":
    return fmt.Sprintf("\\u%04x", cp)
  }
  return string(r)
}

// ---------------------------------------------------------------------------
// charClassRemoveDuplicates
// ---------------------------------------------------------------------------

// [\d\d] -> [\d]
func regexTransformClassRemoveDuplicates(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, _ *regexSlot) {
    class, ok := node.(*regexClassNode)
    if !ok {
      return
    }
    seen := map[string]bool{}
    for i := 0; i < len(class.Expressions); i++ {
      key := regexEqualityKey(class.Expressions[i])
      if seen[key] {
        class.Expressions = append(class.Expressions[:i], class.Expressions[i+1:]...)
        i--
        continue
      }
      seen[key] = true
    }
  })
}

// ---------------------------------------------------------------------------
// quantifiersMerge
// ---------------------------------------------------------------------------

// a{1,2}a{2,3} -> a{3,5}
func regexTransformQuantifiersMerge(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    rep, ok := node.(*regexRepetitionNode)
    if !ok {
      return
    }
    if _, inAlt := slot.parent.(*regexAlternativeNode); !inAlt || slot.index == 0 {
      return
    }
    prev := (*slot.list)[slot.index-1]
    if prevRep, isRep := prev.(*regexRepetitionNode); isRep {
      if regexEqualityKey(prevRep.Expression) != regexEqualityKey(rep.Expression) {
        return
      }
      prevFrom, prevTo, prevHasTo := regexExtractFromTo(prevRep.Quantifier)
      nodeFrom, nodeTo, nodeHasTo := regexExtractFromTo(rep.Quantifier)
      if prevRep.Quantifier.Greedy != rep.Quantifier.Greedy &&
        !regexIsGreedyOpenRange(prevRep.Quantifier) &&
        !regexIsGreedyOpenRange(rep.Quantifier) {
        return
      }
      q := rep.Quantifier
      q.Kind = "Range"
      q.setFrom(prevFrom + nodeFrom)
      if prevHasTo && nodeHasTo {
        q.setTo(prevTo + nodeTo)
      } else {
        q.deleteTo()
      }
      if regexIsGreedyOpenRange(prevRep.Quantifier) || regexIsGreedyOpenRange(q) {
        q.Greedy = true
      }
      regexListRemove(slot.list, slot.iter, slot.index-1)
      return
    }
    if regexEqualityKey(prev) != regexEqualityKey(rep.Expression) {
      return
    }
    regexIncreaseQuantifierByOne(rep.Quantifier)
    regexListRemove(slot.list, slot.iter, slot.index-1)
  })
}

// setFrom / setTo / deleteTo mirror JavaScript object-key mechanics: a
// (re)assigned key that is absent appends to the key order, deletion
// removes it. FieldOrder feeds the equality encoding only.
func (q *regexQuantifierNode) setFrom(v int) {
  q.From = v
  if !strings.ContainsRune(q.FieldOrder, 'f') {
    q.FieldOrder += "f"
  }
}

func (q *regexQuantifierNode) setTo(v int) {
  q.To = v
  q.HasTo = true
  if !strings.ContainsRune(q.FieldOrder, 't') {
    q.FieldOrder += "t"
  }
}

func (q *regexQuantifierNode) deleteTo() {
  q.HasTo = false
  q.FieldOrder = strings.ReplaceAll(q.FieldOrder, "t", "")
}

func (q *regexQuantifierNode) deleteFrom() {
  q.FieldOrder = strings.ReplaceAll(q.FieldOrder, "f", "")
}

// regexExtractFromTo preserves upper-bound presence independently of its value.
// SAFETY: unlike upstream's truthiness check, an explicit zero is a finite bound.
func regexExtractFromTo(q *regexQuantifierNode) (int, int, bool) {
  switch q.Kind {
  case "*":
    return 0, 0, false
  case "+":
    return 1, 0, false
  case "?":
    return 0, 1, true
  }
  if q.HasTo {
    return q.From, q.To, true
  }
  return q.From, 0, false
}

func regexIsGreedyOpenRange(q *regexQuantifierNode) bool {
  return q.Greedy &&
    (q.Kind == "+" || q.Kind == "*" ||
      (q.Kind == "Range" && !q.HasTo))
}

// regexIncreaseQuantifierByOne mirrors transform/utils.js.
func regexIncreaseQuantifierByOne(q *regexQuantifierNode) {
  switch q.Kind {
  case "*":
    q.Kind = "+"
  case "+":
    q.Kind = "Range"
    q.setFrom(2)
    q.deleteTo()
  case "?":
    q.Kind = "Range"
    q.setFrom(1)
    q.setTo(2)
  case "Range":
    q.From++
    if q.HasTo {
      q.To++
    }
  }
}

// ---------------------------------------------------------------------------
// quantifierRangeToSymbol
// ---------------------------------------------------------------------------

// a{0,} -> a*, a{1,} -> a+, a{1} -> a
//
// Note: regexp-tree 0.1.27 (the release the upstream rule depended on) has
// no `a{0,1} -> a?` rewrite; that arrived on master only. `{0,1}` stays.
func regexTransformQuantifierRangeToSymbol(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    rep, ok := node.(*regexRepetitionNode)
    if !ok || rep.Quantifier.Kind != "Range" {
      return
    }
    q := rep.Quantifier
    // a{0,} -> a*
    if q.From == 0 && !q.HasTo {
      q.Kind = "*"
      q.deleteFrom()
      return
    }
    // a{1,} -> a+
    if q.From == 1 && !q.HasTo {
      q.Kind = "+"
      q.deleteFrom()
      return
    }
    // a{1} -> a
    if q.From == 1 && q.HasTo && q.To == 1 {
      slot.set(rep.Expression)
    }
  })
}

// ---------------------------------------------------------------------------
// charClassClassrangesToChars
// ---------------------------------------------------------------------------

// [a-a] -> [a], [a-b] -> [ab]
func regexTransformClassRangesToChars(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    cr, ok := node.(*regexClassRangeNode)
    if !ok {
      return
    }
    if cr.From.codePointIsNaN() || cr.To.codePointIsNaN() {
      return
    }
    if cr.From.CodePoint == cr.To.CodePoint {
      slot.set(cr.From)
      return
    }
    if cr.From.CodePoint == cr.To.CodePoint-1 {
      slot.set(cr.From)
      *slot.list = slices.Insert(*slot.list, slot.index+1, regexNode(cr.To))
    }
  })
}

// ---------------------------------------------------------------------------
// charClassToMeta
// ---------------------------------------------------------------------------

// [0-9] -> [\d], [a-zA-Z_0-9] -> [\w], whitespace batch -> [\s]
func regexTransformClassToMeta(re *regexRegExpNode) {
  hasIFlag := strings.ContainsRune(re.Flags, 'i')
  regexWalk(re, func(node regexNode, _ *regexSlot) {
    class, ok := node.(*regexClassNode)
    if !ok {
      return
    }
    regexRewriteNumberRanges(class)
    regexRewriteWordRanges(class, hasIFlag)
    regexRewriteWhitespaceRanges(class)
  })
}

func regexRewriteNumberRanges(class *regexClassNode) {
  for i, expr := range class.Expressions {
    if cr, ok := expr.(*regexClassRangeNode); ok &&
      cr.From.Value == "0" && cr.To.Value == "9" {
      class.Expressions[i] = &regexCharNode{Value: "\\d", Kind: "meta"}
    }
  }
}

func regexRewriteWordRanges(class *regexClassNode, hasIFlag bool) {
  numberIdx, lowerIdx, upperIdx, underscoreIdx := -1, -1, -1, -1
  for i, expr := range class.Expressions {
    switch {
    case regexIsMetaCharValue(expr, "\\d"):
      numberIdx = i
    case regexIsValueClassRange(expr, "a", "z"):
      lowerIdx = i
    case regexIsValueClassRange(expr, "A", "Z"):
      upperIdx = i
    case regexIsSimpleCharValue(expr, "_"):
      underscoreIdx = i
    }
  }
  if numberIdx < 0 || underscoreIdx < 0 {
    return
  }
  if !((lowerIdx >= 0 && upperIdx >= 0) || (hasIFlag && (lowerIdx >= 0 || upperIdx >= 0))) {
    return
  }
  class.Expressions[numberIdx] = &regexCharNode{Value: "\\w", Kind: "meta"}
  kept := class.Expressions[:0]
  for i, expr := range class.Expressions {
    if i != lowerIdx && i != upperIdx && i != underscoreIdx {
      kept = append(kept, expr)
    }
  }
  class.Expressions = kept
}

// regexWhitespaceClassTests mirrors the upstream whitespaceRangeTests list.
var regexWhitespaceClassTests = []func(regexNode) bool{
  func(n regexNode) bool { return regexIsSimpleCharValue(n, " ") },
  func(n regexNode) bool { return regexIsMetaCharValue(n, "\\f") },
  func(n regexNode) bool { return regexIsMetaCharValue(n, "\\n") },
  func(n regexNode) bool { return regexIsMetaCharValue(n, "\\r") },
  func(n regexNode) bool { return regexIsMetaCharValue(n, "\\t") },
  func(n regexNode) bool { return regexIsMetaCharValue(n, "\\v") },
  func(n regexNode) bool { return regexIsUnicodeCodePoint(n, 0x00a0) },
  func(n regexNode) bool { return regexIsUnicodeCodePoint(n, 0x1680) },
  func(n regexNode) bool { return regexIsUnicodeCodePoint(n, 0x2028) },
  func(n regexNode) bool { return regexIsUnicodeCodePoint(n, 0x2029) },
  func(n regexNode) bool { return regexIsUnicodeCodePoint(n, 0x202f) },
  func(n regexNode) bool { return regexIsUnicodeCodePoint(n, 0x205f) },
  func(n regexNode) bool { return regexIsUnicodeCodePoint(n, 0x3000) },
  func(n regexNode) bool { return regexIsUnicodeCodePoint(n, 0xfeff) },
  func(n regexNode) bool {
    cr, ok := n.(*regexClassRangeNode)
    return ok && regexIsUnicodeCodePoint(cr.From, 0x2000) && regexIsUnicodeCodePoint(cr.To, 0x200a)
  },
}

func regexRewriteWhitespaceRanges(class *regexClassNode) {
  for _, test := range regexWhitespaceClassTests {
    if !slices.ContainsFunc(class.Expressions, test) {
      return
    }
  }
  // Put \s in place of \n.
  for _, expr := range class.Expressions {
    if regexIsMetaCharValue(expr, "\\n") {
      ch := expr.(*regexCharNode)
      ch.Value = "\\s"
      ch.SymbolState = regexFieldAbsent
      ch.CodePointState = regexFieldNaN
      break
    }
  }
  class.Expressions = slices.DeleteFunc(class.Expressions, func(expr regexNode) bool {
    return slices.ContainsFunc(regexWhitespaceClassTests, func(test func(regexNode) bool) bool { return test(expr) })
  })
}

func regexIsSimpleCharValue(n regexNode, value string) bool {
  ch, ok := n.(*regexCharNode)
  return ok && ch.Kind == "simple" && ch.Value == value
}

func regexIsMetaCharValue(n regexNode, value string) bool {
  ch, ok := n.(*regexCharNode)
  return ok && ch.Kind == "meta" && ch.Value == value
}

func regexIsValueClassRange(n regexNode, from, to string) bool {
  cr, ok := n.(*regexClassRangeNode)
  return ok && cr.From.Value == from && cr.To.Value == to
}

func regexIsUnicodeCodePoint(n regexNode, cp int) bool {
  ch, ok := n.(*regexCharNode)
  return ok && ch.Kind == "unicode" && ch.CodePointState == regexFieldValue && ch.CodePoint == cp
}

// ---------------------------------------------------------------------------
// charClassToSingleChar
// ---------------------------------------------------------------------------

// [\d] -> \d, [^\w] -> \W
func regexTransformClassToSingleChar(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    class, ok := node.(*regexClassNode)
    if !ok || len(class.Expressions) != 1 {
      return
    }
    if !regexHasSafeExtractionSiblings(slot) {
      return
    }
    member, isChar := class.Expressions[0].(*regexCharNode)
    if !isChar || member.Value == "\\b" {
      return
    }
    value := member.Value
    if class.Negative {
      if !regexIsInvertibleMeta(value) {
        return
      }
      value = regexInverseMeta(value)
    }
    escaped := member.EscapedState == regexFieldValue && member.Escaped
    slot.set(&regexCharNode{
      Value: value, Kind: member.Kind,
      Escaped:      escaped || regexSingleCharShouldEscape(value),
      EscapedState: regexFieldValue, // upstream always writes the key
    })
  })
}

// regexHasSafeExtractionSiblings blocks extraction (and ungrouping) when
// the previous Alternative sibling ends in a decimal spelling that a bare
// digit would extend: \1[0] must not become \10.
func regexHasSafeExtractionSiblings(slot *regexSlot) bool {
  if _, inAlt := slot.parent.(*regexAlternativeNode); !inAlt || slot.index == 0 {
    return true
  }
  switch prev := (*slot.list)[slot.index-1].(type) {
  case *regexBackreferenceNode:
    if prev.Kind == "number" {
      return false
    }
  case *regexCharNode:
    // SAFETY: upstream only guards kind "decimal" because regexp-tree
    // labels all legacy \NNN escapes decimal; this parser labels them
    // "oct", so both kinds guard.
    if prev.Kind == "decimal" || prev.Kind == "oct" {
      return false
    }
  }
  return true
}

func regexIsInvertibleMeta(value string) bool {
  if len(value) != 2 || value[0] != '\\' {
    return false
  }
  return strings.ContainsRune("dwsDWS", rune(value[1]))
}

func regexInverseMeta(value string) string {
  r := rune(value[1])
  if strings.ContainsRune("dws", r) {
    return "\\" + strings.ToUpper(string(r))
  }
  return "\\" + strings.ToLower(string(r))
}

// Note: \{ and \} stay escaped so a[{]2[}] does not turn into a{2}.
func regexSingleCharShouldEscape(value string) bool {
  return len(value) == 1 && strings.ContainsAny(value, "*[()+?$./{}|")
}

// ---------------------------------------------------------------------------
// charEscapeUnescape
// ---------------------------------------------------------------------------

// \e -> e, [\(] -> [(]
func regexTransformEscapeUnescape(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    ch, ok := node.(*regexCharNode)
    if !ok || ch.EscapedState != regexFieldValue || !ch.Escaped {
      return
    }
    if regexShouldUnescape(ch, slot) {
      ch.Escaped = false
      ch.EscapedState = regexFieldAbsent
    }
  })
}

func regexShouldUnescape(ch *regexCharNode, slot *regexSlot) bool {
  if !slot.inClass() {
    return !regexPreservesEscape(ch, slot)
  }
  return !regexPreservesInCharClass(ch, slot)
}

// \], \\, \^ (leading, in a positive class), \- keep their escapes inside
// classes.
func regexPreservesInCharClass(ch *regexCharNode, slot *regexSlot) bool {
  switch ch.Value {
  case "^":
    class, ok := slot.parent.(*regexClassNode)
    return ok && slot.index == 0 && !class.Negative
  case "-", "]", "\\":
    return true
  }
  return false
}

func regexPreservesEscape(ch *regexCharNode, slot *regexSlot) bool {
  value := ch.Value
  if value == "{" {
    return regexPreservesOpeningCurlyBraceEscape(slot)
  }
  if value == "}" {
    return regexPreservesClosingCurlyBraceEscape(slot)
  }
  return len(value) == 1 && strings.ContainsAny(value, "*[()+?^$./\\|")
}

// regexConsumeNumbers counts adjacent plain digit chars starting at
// startIndex and walking by step, which is 1 or -1.
func regexConsumeNumbers(list []regexNode, startIndex, step int) int {
  count := 0
  for i := startIndex; i >= 0 && i < len(list) && regexIsPlainDigit(list[i]); i += step {
    count++
  }
  return count
}

func regexIsPlainDigit(n regexNode) bool {
  ch, ok := n.(*regexCharNode)
  return ok && len(ch.Value) == 1 && isAsciiDigit(ch.Value[0]) && regexIsPlainSimpleChar(n, ch.Value)
}

func regexIsPlainSimpleChar(n regexNode, value string) bool {
  ch, ok := n.(*regexCharNode)
  return ok && ch.Kind == "simple" &&
    !(ch.EscapedState == regexFieldValue && ch.Escaped) &&
    ch.Value == value
}

// Avoid \{3} or \{3,} or \{3,4} turning into a quantifier.
func regexPreservesOpeningCurlyBraceEscape(slot *regexSlot) bool {
  if slot.list == nil {
    return false
  }
  list := *slot.list
  digits := regexConsumeNumbers(list, slot.index+1, 1)
  i := slot.index + digits + 1
  if digits == 0 || i >= len(list) {
    return false
  }
  if regexIsPlainSimpleChar(list[i], ",") {
    i += regexConsumeNumbers(list, i+1, 1) + 1
  }
  return i < len(list) && regexIsPlainSimpleChar(list[i], "}")
}

// Avoid {3\} or {3,\} turning into a quantifier.
func regexPreservesClosingCurlyBraceEscape(slot *regexSlot) bool {
  if slot.list == nil {
    return false
  }
  list := *slot.list
  digits := regexConsumeNumbers(list, slot.index-1, -1)
  i := slot.index - digits - 1
  if i >= 0 && regexIsPlainSimpleChar(list[i], ",") {
    digits = regexConsumeNumbers(list, i-1, -1)
    i -= digits + 1
  }
  return digits > 0 && i >= 0 && regexIsPlainSimpleChar(list[i], "{")
}

// ---------------------------------------------------------------------------
// charClassClassrangesMerge
// ---------------------------------------------------------------------------

// [a-ec] -> [a-e], [\w\da-f] -> [\w], [abcdef] -> [a-f]
func regexTransformClassRangesMerge(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, _ *regexSlot) {
    class, ok := node.(*regexClassNode)
    if !ok {
      return
    }
    var metas []string
    for _, expr := range class.Expressions {
      if regexIsMergeMeta(expr) {
        metas = append(metas, expr.(*regexCharNode).Value)
      }
    }
    sort.SliceStable(class.Expressions, func(i, j int) bool {
      return regexSortCharClassCompare(class.Expressions[i], class.Expressions[j]) < 0
    })
    exprs := &class.Expressions
    for i := 0; i < len(*exprs); i++ {
      expr := (*exprs)[i]
      var prevExpr, nextExpr regexNode
      if i > 0 {
        prevExpr = (*exprs)[i-1]
      }
      if i+1 < len(*exprs) {
        nextExpr = (*exprs)[i+1]
      }
      if regexFitsInMetas(expr, metas) ||
        regexCombinesWithPrecedingClassRange(expr, prevExpr) ||
        regexCombinesWithFollowingClassRange(expr, nextExpr) {
        *exprs = append((*exprs)[:i], (*exprs)[i+1:]...)
        i--
        continue
      }
      merged := regexCharCombinesWithPrecedingChars(expr, i, exprs)
      if merged > 0 {
        *exprs = append((*exprs)[:i-merged+1], (*exprs)[i+1:]...)
        i -= merged
      }
    }
  })
}

// regexSortCharClassCompare ports sortCharClass; a NaN comparison result is
// mapped to 0 (JavaScript's engines treat a NaN comparator result as "keep
// order" in their stable sorts).
func regexSortCharClassCompare(a, b regexNode) float64 {
  av, bv := regexClassSortValue(a), regexClassSortValue(b)
  if av == bv {
    aRange, aIsRange := a.(*regexClassRangeNode)
    bRange, bIsRange := b.(*regexClassRangeNode)
    switch {
    case aIsRange && bIsRange:
      av, bv = regexClassSortValue(aRange.To), regexClassSortValue(bRange.To)
    case aIsRange:
      return -1
    case bIsRange:
      return 1
    case regexIsMergeMeta(a) && regexIsMergeMeta(b), regexIsControlChar(a) && regexIsControlChar(b):
      return float64(strings.Compare(a.(*regexCharNode).Value, b.(*regexCharNode).Value))
    }
  }
  diff := av - bv
  if math.IsNaN(diff) {
    return 0
  }
  return diff
}

// regexClassSortValue returns the place of a class member, which is a char or a
// range.
func regexClassSortValue(n regexNode) float64 {
  ch, ok := n.(*regexCharNode)
  switch {
  case !ok:
    // Upstream reads the raw from.codePoint here (no special cases), so a
    // range with a meta endpoint sorts as NaN — order preserved.
    ch = n.(*regexClassRangeNode).From
  case ch.Value == "-", ch.Kind == "control":
    return math.Inf(1)
  case ch.Kind == "meta" && ch.codePointIsNaN():
    return -1
  }
  if ch.codePointIsNaN() {
    return math.NaN()
  }
  return float64(ch.CodePoint)
}

// regexIsMergeMeta reports a Char of kind meta whose value is one of
// \d \w \s \D \W \S.
func regexIsMergeMeta(n regexNode) bool {
  ch, ok := n.(*regexCharNode)
  return ok && ch.Kind == "meta" && regexIsInvertibleMeta(ch.Value)
}

func regexIsControlChar(n regexNode) bool {
  ch, ok := n.(*regexCharNode)
  return ok && ch.Kind == "control"
}

func regexFitsInMetas(n regexNode, metas []string) bool {
  return slices.ContainsFunc(metas, func(meta string) bool { return regexFitsInMeta(n, meta) })
}

// regexFitsInMeta reports whether one of the predefined classes holds every
// character of a class member.
func regexFitsInMeta(n regexNode, meta string) bool {
  if regexIsMergeMeta(n) {
    switch meta {
    case "\\S":
      return regexIsMetaCharValue(n, "\\w") || regexIsMetaCharValue(n, "\\d")
    case "\\D":
      return regexIsMetaCharValue(n, "\\W") || regexIsMetaCharValue(n, "\\s")
    case "\\w":
      return regexIsMetaCharValue(n, "\\d")
    case "\\W":
      return regexIsMetaCharValue(n, "\\s")
    }
    return false
  }
  from, to, ok := regexCodePoints(n)
  if !ok {
    return false
  }
  // SAFETY: endpoint membership proves containment only for convex sets.
  // Word, whitespace and complement sets have gaps, so compare the entire
  // interval with their constituent ranges rather than dropping its interior.
  complement := meta == "\\D" || meta == "\\W" || meta == "\\S"
  for _, interval := range regexMetaIntervals[strings.ToLower(meta)] {
    if complement {
      if from <= interval[1] && to >= interval[0] {
        return false
      }
    } else if from >= interval[0] && to <= interval[1] {
      return true
    }
  }
  return complement
}

// regexCodePoints returns the first and the last code point of a class member. A
// range that starts or ends with a class such as `\d` has none.
func regexCodePoints(n regexNode) (int, int, bool) {
  from, _ := n.(*regexCharNode)
  to := from
  if span, ok := n.(*regexClassRangeNode); ok {
    from, to = span.From, span.To
  }
  return from.CodePoint, to.CodePoint, !from.codePointIsNaN() && !to.codePointIsNaN()
}

// regexMetaIntervals holds the disjoint code-point intervals of the predefined
// ECMAScript classes. Uppercase classes complement the same sets.
var regexMetaIntervals = map[string][][2]int{
  "\\d": {{0x30, 0x39}},
  "\\w": {{0x30, 0x39}, {0x41, 0x5a}, {0x5f, 0x5f}, {0x61, 0x7a}},
  "\\s": {{0x9, 0xd}, {0x20, 0x20}, {0xa0, 0xa0}, {0x1680, 0x1680},
    {0x2000, 0x200a}, {0x2028, 0x2029}, {0x202f, 0x202f}, {0x205f, 0x205f},
    {0x3000, 0x3000}, {0xfeff, 0xfeff}},
}

// regexCombinesWithPrecedingClassRange merges a member into the range before it,
// which starts no later, as the members are sorted.
func regexCombinesWithPrecedingClassRange(expr, preceding regexNode) bool {
  cr, ok := preceding.(*regexClassRangeNode)
  if !ok {
    return false
  }
  low, high, known := regexCodePoints(cr)
  from, to, ok := regexCodePoints(expr)
  if !known || !ok {
    return false
  }
  if from >= low && to <= high {
    // [a-gc] -> [a-g]
    return true
  }
  switch n := expr.(type) {
  case *regexCharNode:
    if regexIsMetaWCharOrCode(n) && from == high+1 {
      // [a-de] -> [a-e]
      cr.To = n
      return true
    }
  case *regexClassRangeNode:
    if from >= low && from <= high+1 {
      // [a-db-f] -> [a-f]
      cr.To = n.To
      return true
    }
  }
  return false
}

func regexCombinesWithFollowingClassRange(expr, following regexNode) bool {
  cr, ok := following.(*regexClassRangeNode)
  if !ok {
    return false
  }
  // [ab-e] -> [a-e]
  if ch, isChar := expr.(*regexCharNode); isChar && regexIsMetaWCharOrCode(ch) &&
    !cr.From.codePointIsNaN() && cr.From.CodePoint == ch.CodePoint+1 {
    cr.From = ch
    return true
  }
  return false
}

// regexCharCombinesWithPrecedingChars collapses runs of consecutive chars
// into a range: [abcdef] -> [a-f]. Returns the number of chars merged.
func regexCharCombinesWithPrecedingChars(expr regexNode, index int, exprs *[]regexNode) int {
  ch, ok := expr.(*regexCharNode)
  if !ok || !regexIsMetaWCharOrCode(ch) {
    return 0
  }
  merged := 0
  i := index
  for i > 0 {
    current, curOK := (*exprs)[i].(*regexCharNode)
    preceding, preOK := (*exprs)[i-1].(*regexCharNode)
    if curOK && preOK && regexIsMetaWCharOrCode(preceding) &&
      preceding.CodePoint == current.CodePoint-1 {
      merged++
      i--
    } else {
      break
    }
  }
  if merged > 1 {
    (*exprs)[i] = &regexClassRangeNode{From: (*exprs)[i].(*regexCharNode), To: ch}
    return merged
  }
  return 0
}

func regexIsMetaWCharOrCode(ch *regexCharNode) bool {
  return !ch.codePointIsNaN() && (regexFitsInMeta(ch, "\\w") ||
    ch.Kind == "unicode" || ch.Kind == "hex" || ch.Kind == "oct" || ch.Kind == "decimal")
}

// ---------------------------------------------------------------------------
// disjunctionRemoveDuplicates
// ---------------------------------------------------------------------------

// (ab|bc|ab) -> (ab|bc)
func regexTransformDisjunctionRemoveDuplicates(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    disjunction, ok := node.(*regexDisjunctionNode)
    if !ok {
      return
    }
    if _, nested := slot.parent.(*regexDisjunctionNode); nested {
      // The outermost disjunction has already settled all its alternatives.
      return
    }
    parts := regexDisjunctionToList(disjunction)
    seen := map[string]bool{}
    unique := parts[:0]
    for _, part := range parts {
      key := "null"
      if part != nil {
        key = regexEqualityKey(part)
      }
      if seen[key] {
        continue
      }
      seen[key] = true
      unique = append(unique, part)
    }
    slot.set(regexListToDisjunction(unique))
  })
}

func regexDisjunctionToList(node *regexDisjunctionNode) []regexNode {
  var list []regexNode
  if left, ok := node.Left.(*regexDisjunctionNode); ok {
    list = append(regexDisjunctionToList(left), node.Right)
  } else {
    list = []regexNode{node.Left, node.Right}
  }
  return list
}

func regexListToDisjunction(list []regexNode) regexNode {
  node := list[0]
  for _, right := range list[1:] {
    node = &regexDisjunctionNode{Left: node, Right: right}
  }
  return node
}

// ---------------------------------------------------------------------------
// groupSingleCharsToCharClass
// ---------------------------------------------------------------------------

// (a|b|c) -> ([abc]), (?:a|b|c) -> [abc], top-level a|b|c -> [abc]
//
// Upstream fires on the Disjunction and replaces through the parent path:
// a capturing group keeps the group and swaps its expression, while a
// non-capturing group is itself replaced by the class. This port fires at
// the slots it can reach (the RegExp body and each Group), which visits the
// same parent set.
func regexTransformGroupSingleCharsToClass(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    if disjunction, ok := node.(*regexDisjunctionNode); ok {
      if _, isBody := slot.parent.(*regexRegExpNode); isBody {
        if class := regexSingleCharsClass(disjunction); class != nil {
          slot.set(class)
        }
      }
      return
    }
    group, ok := node.(*regexGroupNode)
    if !ok {
      return
    }
    disjunction, isDisjunction := group.Expression.(*regexDisjunctionNode)
    if !isDisjunction {
      return
    }
    class := regexSingleCharsClass(disjunction)
    if class == nil {
      return
    }
    if group.Capturing {
      group.Expression = class
      return
    }
    slot.set(class)
  })
}

// regexSingleCharsClass builds the replacement CharacterClass for a
// single-char disjunction, or nil when the disjunction does not qualify.
func regexSingleCharsClass(disjunction *regexDisjunctionNode) *regexClassNode {
  charset := map[string]*regexCharNode{}
  var order []string
  if !regexCollectSingleChars(disjunction, charset, &order) {
    return nil
  }
  sort.SliceStable(order, func(i, j int) bool {
    // SAFETY: between two members a `-` would make them a range.
    if order[i] == "-" || order[j] == "-" {
      return order[i] != "-"
    }
    return order[i] < order[j]
  })
  members := make([]regexNode, 0, len(order))
  for _, key := range order {
    members = append(members, charset[key])
  }
  return &regexClassNode{Expressions: members}
}

// regexCollectSingleChars ports shouldProcess: walks a disjunction whose
// parts are single chars or positive flat classes of chars.
func regexCollectSingleChars(expr regexNode, charset map[string]*regexCharNode, order *[]string) bool {
  switch n := expr.(type) {
  case *regexDisjunctionNode:
    return regexCollectSingleChars(n.Left, charset, order) &&
      regexCollectSingleChars(n.Right, charset, order)
  case *regexCharNode:
    if n.Kind == "meta" && n.SymbolState == regexFieldValue && n.Symbol == "." {
      return false
    }
    if _, exists := charset[n.Value]; !exists {
      *order = append(*order, n.Value)
    }
    charset[n.Value] = n
    return true
  case *regexClassNode:
    if n.Negative {
      return false
    }
    for _, member := range n.Expressions {
      if !regexCollectSingleChars(member, charset, order) {
        return false
      }
    }
    return true
  }
  return false
}

// regexUTF16Less compares strings by UTF-16 code units, matching the default
// order of JavaScript's Array#sort.
func regexUTF16Less(a, b string) bool {
  return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b))) < 0
}

// ---------------------------------------------------------------------------
// removeEmptyGroup
// ---------------------------------------------------------------------------

// (?:)a -> a, (?:)+ -> (?:)
func regexTransformRemoveEmptyGroup(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    group, ok := node.(*regexGroupNode)
    if !ok || group.Capturing || group.Expression != nil {
      return
    }
    switch slot.parent.(type) {
    case *regexRepetitionNode:
      // The group's slot is the repetition's expression; the repetition
      // itself must be replaced by the group in ITS parent slot. The
      // walker cannot reach that slot from here, so this case is handled
      // by the dedicated pass below.
    case *regexRegExpNode:
      // Keep a lone (?:) as the whole pattern.
    default:
      slot.remove()
    }
  })
  // Second, structural pass: (?:)+ -> (?:). Upstream reaches the parent
  // repetition through path.getParent().replace(); this walker replaces
  // Repetition nodes whose expression is an empty non-capturing group.
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    rep, ok := node.(*regexRepetitionNode)
    if !ok {
      return
    }
    if group, isGroup := rep.Expression.(*regexGroupNode); isGroup &&
      !group.Capturing && group.Expression == nil {
      slot.set(group)
    }
  })
}

// ---------------------------------------------------------------------------
// ungroup
// ---------------------------------------------------------------------------

// (?:a) -> a
//
// The Alternative-merge case reproduces an upstream traversal subtlety:
// regexp-tree's merge replaces the parent Alternative with a rebuilt node
// and deletes the old node's registry path, so every later ungroup whose
// parent is that same Alternative silently no-ops for the rest of the pass
// (the next optimizer round picks it up). This port splices in place,
// marks the Alternative dirty, skips further ungroups under it this pass,
// and resumes iteration after the spliced-in segment — reaching the same
// per-pass strings the upstream accept/rollback guard sees.
func regexTransformUngroup(re *regexRegExpNode) {
  dirty := map[*regexAlternativeNode]bool{}
  regexWalk(re, func(node regexNode, slot *regexSlot) {
    group, ok := node.(*regexGroupNode)
    if !ok || group.Capturing || group.Expression == nil {
      return
    }
    parentAlt, parentIsAlt := slot.parent.(*regexAlternativeNode)
    if parentIsAlt && dirty[parentAlt] {
      return
    }
    if !regexHasSafeExtractionSiblings(slot) {
      return
    }
    child := group.Expression
    // Don't optimize /a(?:b|c)/ to /ab|c/; /(?:b|c)/ -> /b|c/ is ok.
    if _, isDisjunction := child.(*regexDisjunctionNode); isDisjunction {
      if _, parentIsRegExp := slot.parent.(*regexRegExpNode); !parentIsRegExp {
        return
      }
    }
    // Don't optimize /(?:ab)+/ to /ab+/; /(?:a)+/ and /(?:[a-d])+/ are ok.
    if _, parentIsRepetition := slot.parent.(*regexRepetitionNode); parentIsRepetition {
      switch child.(type) {
      case *regexCharNode, *regexClassNode:
      default:
        return
      }
    }
    if alt, childIsAlt := child.(*regexAlternativeNode); childIsAlt {
      // A multi-term group body merges only into a surrounding
      // Alternative; under any other parent it stays grouped.
      if parentIsAlt {
        *slot.list = slices.Replace(*slot.list, slot.index, slot.index+1, alt.Expressions...)
        slot.iter.i += len(alt.Expressions) - 1
        dirty[parentAlt] = true
      }
      return
    }
    slot.set(child)
  })
}

// ---------------------------------------------------------------------------
// combineRepeatingPatterns
// ---------------------------------------------------------------------------

// abcabcabc -> (?:abc){3}
func regexTransformCombineRepeating(re *regexRegExpNode) {
  regexWalk(re, func(node regexNode, _ *regexSlot) {
    alt, ok := node.(*regexAlternativeNode)
    if !ok {
      return
    }
    same := regexIdentities{ids: map[regexNode]int{}, keys: map[string]int{}}
    index := 1
    for index < len(alt.Expressions) {
      index = max(1, regexCombineRepeatingPatternLeft(alt, index, same))
      if index >= len(alt.Expressions) {
        break
      }
      index = max(1, regexCombineWithPreviousRepetition(alt, index, same))
      if index >= len(alt.Expressions) {
        break
      }
      index = max(1, regexCombineRepetitionWithPrevious(alt, index, same))
      index++
    }
  })
}

// regexIdentities numbers the terms of one sequence, equal ones alike.
//
// The combinations compare every run of terms with the run before it. Encoding
// the runs each time takes the cube of the number of terms, so each term is
// encoded once and the runs compare numbers.
type regexIdentities struct {
  ids  map[regexNode]int
  keys map[string]int
}

func (s regexIdentities) of(node regexNode) int {
  if id, ok := s.ids[node]; ok {
    return id
  }
  key := regexEqualityKey(node)
  id, ok := s.keys[key]
  if !ok {
    id = len(s.keys)
    s.keys[key] = id
  }
  s.ids[node] = id
  return id
}

// equal reports whether two runs hold equal terms.
func (s regexIdentities) equal(left, right []regexNode) bool {
  return slices.EqualFunc(left, right, func(a, b regexNode) bool { return s.of(a) == s.of(b) })
}

// repeatOnce adds one repetition to a term, which is another term afterwards.
func (s regexIdentities) repeatOnce(rep *regexRepetitionNode) {
  regexIncreaseQuantifierByOne(rep.Quantifier)
  delete(s.ids, rep)
}

// abcabc -> (?:abc){2}
func regexCombineRepeatingPatternLeft(alt *regexAlternativeNode, index int, same regexIdentities) int {
  exprs := alt.Expressions
  child := exprs[index]
  nbPossibleLengths := (index + 1) / 2
  for i := 0; i < nbPossibleLengths; i++ {
    startIndex := index - 2*i - 1
    if same.equal(exprs[startIndex:index-i], exprs[index-i:index+1]) {
      rightNode := child
      if i > 0 {
        rightNode = &regexAlternativeNode{
          Expressions: append([]regexNode{}, exprs[index-i:index+1]...),
        }
      }
      var expression regexNode
      switch rightNode.(type) {
      case *regexAssertionNode:
        // SAFETY: no quantifier may follow an assertion.
        continue
      case *regexRepetitionNode, *regexAlternativeNode:
        expression = &regexGroupNode{Capturing: false, Expression: rightNode}
      default:
        expression = rightNode
      }
      replacement := &regexRepetitionNode{
        Expression: expression,
        Quantifier: &regexQuantifierNode{
          Kind: "Range", From: 2, To: 2, HasTo: true, Greedy: true,
          FieldOrder: "ftg",
        },
      }
      // Remove the 2i+1 nodes before child, then replace child.
      alt.Expressions = append(exprs[:startIndex], exprs[index:]...)
      alt.Expressions[startIndex] = replacement
      return startIndex
    }
  }
  return index
}

// (?:abc){2}abc -> (?:abc){3}
func regexCombineWithPreviousRepetition(alt *regexAlternativeNode, index int, same regexIdentities) int {
  exprs := alt.Expressions
  for i := 0; i < index; i++ {
    prevRep, isRep := exprs[i].(*regexRepetitionNode)
    if !isRep || !prevRep.Quantifier.Greedy {
      continue
    }
    left := prevRep.Expression
    if group, isGroup := left.(*regexGroupNode); isGroup && !group.Capturing {
      left = group.Expression
    }
    repeats := false
    if i+1 == index {
      right := exprs[index]
      if group, isGroup := right.(*regexGroupNode); isGroup && !group.Capturing {
        right = group.Expression
      }
      repeats = left != nil && right != nil && same.of(left) == same.of(right)
    } else if leftAlt, isAlt := left.(*regexAlternativeNode); isAlt {
      repeats = same.equal(leftAlt.Expressions, exprs[i+1:index+1])
    }
    if repeats {
      alt.Expressions = append(exprs[:i+1], exprs[index+1:]...)
      same.repeatOnce(prevRep)
      return i
    }
  }
  return index
}

// abc(?:abc){2} -> (?:abc){3}
func regexCombineRepetitionWithPrevious(alt *regexAlternativeNode, index int, same regexIdentities) int {
  exprs := alt.Expressions
  childRep, isRep := exprs[index].(*regexRepetitionNode)
  if !isRep || !childRep.Quantifier.Greedy {
    return index
  }
  right := childRep.Expression
  if group, isGroup := right.(*regexGroupNode); isGroup && !group.Capturing {
    right = group.Expression
  }
  rightLength, repeats := 1, false
  if rightAlt, isAlt := right.(*regexAlternativeNode); isAlt {
    rightLength = len(rightAlt.Expressions)
    if index-rightLength < 0 {
      return index
    }
    repeats = same.equal(exprs[index-rightLength:index], rightAlt.Expressions)
  } else {
    left := exprs[index-1]
    if group, isGroup := left.(*regexGroupNode); isGroup && !group.Capturing {
      left = group.Expression
    }
    repeats = left != nil && right != nil && same.of(left) == same.of(right)
  }
  if repeats {
    alt.Expressions = append(exprs[:index-rightLength], exprs[index:]...)
    same.repeatOnce(childRep)
    return index - rightLength
  }
  return index
}
