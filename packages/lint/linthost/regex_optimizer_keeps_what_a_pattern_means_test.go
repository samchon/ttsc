package linthost

import (
  "strings"
  "testing"
)

// TestRegexOptimizerKeepsWhatAPatternMeans verifies a rewritten pattern still
// means the tree it was printed from.
//
// The optimizer changes a tree, and neighbours that a bracket kept apart can
// touch in the text: `[\0]1` without its brackets is the octal escape `\01`
// (#2961). It also encoded every run of terms again for each comparison.
//
//  1. Optimize patterns in which some rewrite would mean something else, and
//     require the text without that rewrite.
//  2. Put a sound rewrite beside a refused one, and require the sound one.
//  3. Optimize sequences of 200 and 400 different terms, and require allocations
//     that grow with the terms, not with their square.
//
// @evidence contracts/testing.md#behavioral-verification The maintained optimizer rewrites each literal, and its exact text and its allocations are compared.
// @evidence contracts/testing.md#independent-expectations Every expected text is authored from ECMAScript's grammar with Annex B: octal escapes, backreferences, quantifiers, class members, and code units without the u flag.
// @evidence contracts/testing.md#distinguishing-cases A refused rewrite stands alone and beside a sound one, so an optimizer that gives up a whole pattern fails as well as one that takes everything. Twice the terms separate linear from quadratic work.
// @evidence contracts/testing.md#execution-ownership The optimizer runs over strings in the lint Go process, without a Program, a file or a JavaScript engine.
func TestRegexOptimizerKeepsWhatAPatternMeans(t *testing.T) {
  for _, row := range []struct{ literal, want string }{
    // An octal escape, a backreference and a quantifier.
    {`/[\0]1/`, `/[\0]1/`},
    {`/[\0]1[0-9]/`, `/[\0]1\d/`},
    {`/(a)[\1]/`, `/(a)[\1]/`},
    {`/(a)[\1][0-9]/`, `/(a)[\1]\d/`},
    {`/a{[2]}/`, `/a{[2]}/`},
    // No quantifier follows an assertion, and an empty literal is a comment.
    {`/$$$$$/`, `/$$$$$/`},
    {`/(?:)(?:)/`, `/(?:)/`},
    // The members of a new class neither end it nor form a range.
    {`/(\)|\]|\}|a)/`, `/([)\]a}])/`},
    {`/(\+|-|\*|\/)/`, `/([*+/-])/`},
    // Without the u flag these are two code units each.
    {`/(👍|👎)/`, `/(👍|👎)/`},
    {`/(?:👍)+/`, `/(?:👍)+/`},
    // A backslash and a c, and a letter that equals no other by its upper case.
    {`/[\c]/`, `/[\c]/`},
    {`/ϴ/i`, `/ϴ/i`},
  } {
    for _, blacklist := range []map[string]bool{nil, {"charClassClassrangesMerge": true}} {
      got, err := regexOptimizeLiteral(row.literal, blacklist)
      if err != nil {
        t.Errorf("%s: %v", row.literal, err)
      } else if got != row.want {
        t.Errorf("%s without %v becomes %s, want %s", row.literal, blacklist, got, row.want)
      }
    }
  }

  allocations := func(terms int) float64 {
    var pattern strings.Builder
    for i := range terms {
      pattern.WriteRune(rune(0x4e00 + i))
    }
    literal := "/" + pattern.String() + "/"
    return testing.AllocsPerRun(3, func() {
      if got, err := regexOptimizeLiteral(literal, nil); err != nil || got != literal {
        t.Errorf("%d different terms become %q, %v", terms, got, err)
      }
    })
  }
  if single, double := allocations(200), allocations(400); double > 3*single {
    t.Errorf("200 terms take %.0f allocations and 400 take %.0f, want about twice as many", single, double)
  }
}
