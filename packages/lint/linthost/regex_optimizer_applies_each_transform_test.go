package linthost

import "testing"

// TestRegexOptimizerAppliesEachTransform verifies what every transform rewrites
// and the nearest pattern it leaves alone.
//
// Most branches of the optimizer had no case. Two misreadings of the parser
// reached its output: `/\u+041/` became `/A/`, and the braces of a bound beyond
// the integers passed for text (#3760).
//
//  1. Optimize literals in the order of the transforms, and require the text.
//  2. Turn a transform off, so that a later one meets the pattern.
//  3. Judge a tree whose text means something else, and clean the patterns that
//     must stay as they are.
//
// @evidence contracts/testing.md#behavioral-verification The maintained optimizer, judge and constructor table answer for each literal, and the whole text is compared.
// @evidence contracts/testing.md#independent-expectations Every text is authored from what ECMAScript's grammar with Annex B lets the pattern match, and from the rule that a rewrite is never longer.
// @evidence contracts/testing.md#distinguishing-cases Each rewrite stands beside a pattern that differs by one class, bound, escape or neighbour and keeps its text.
// @evidence contracts/testing.md#execution-ownership The optimizer runs over strings in the lint Go process, without a Program, a file or a JavaScript engine.
func TestRegexOptimizerAppliesEachTransform(t *testing.T) {
  const spaces = `\f\n\r\t\v\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000`
  for _, row := range []struct{ literal, want string }{
    // What the parser must not misread.
    {`/\u+041/`, `/u+041/`},
    {`/a{99999999999999999999}[0-9]/`, ``},
    {`/a{4294967296}[0-9]/`, ``},
    {`/\x41/u`, `/\x41/u`},
    {`/\x41/v`, `/\x41/v`},

    // Codes to characters.
    {`/\x41\u0042\103/`, `/ABC/`},
    {`/\x2f\u002a/`, `/\/\*/`},
    {`/\x7f\u00e9/`, `/\x7f\u00e9/`},
    {`/[\x5e\x5d]/`, `/[\]^]/`},
    {`/[\x30-\x39]/`, `/\d/`},
    {`/[\x2f-\x39]/`, `/[\x2f-\x39]/`},
    {`/[\d-\x41]/`, `/[\d-\x41]/`},

    // Lower case under the i flag.
    {`/AB/i`, `/ab/i`},
    {`/AB/`, `/AB/`},
    {`/\xC0\300\u00C0/i`, `/\xe0\340\u00e0/i`},
    {`/İ/i`, `/İ/i`},
    {`/\u1E00/i`, `/\u1E00/i`},
    {`/[A-F]/i`, `/[a-f]/i`},
    {`/[A-_]/i`, `/[A-_]/i`},
    {`/[\d-F]/i`, `/[\d-F]/i`},

    // Repeated members and quantifiers.
    {`/[\d\d]/`, `/\d/`},
    {`/[\d0-9]/`, `/\d/`},
    {`/aa*/`, `/a+/`},
    {`/a*a/`, `/a+/`},
    {`/[^xz][^xz]?/`, `/[^xz]{1,2}/`},
    {`/[^xz][^xz]+/`, `/[^xz]{2,}/`},
    {`/[^xz][^xz]{2,3}/`, `/[^xz]{3,4}/`},
    {`/\w*\w+/`, `/\w+/`},
    {`/\w+?\w*/`, `/\w+/`},
    {`/\w{1,2}?\w{1,2}/`, `/\w{1,2}?\w{1,2}/`},
    {`/a+b+/`, `/a+b+/`},
    {`/a+a+/`, `/a+a+/`},
    {`/a{1,}b{0,}/`, `/a+b*/`},

    // Ranges to characters, and classes to their shorthand.
    {`/[a-a]/`, `/a/`},
    {`/[a-b]/`, `/[ab]/`},
    {`/[\d-z]/`, `/[\d-z]/`},
    {`/[ ` + spaces + `\ufeff]/`, `/\s/`},
    {`/[^x ` + spaces + `\ufeff]/`, `/[^\sx]/`},
    {`/[^\D]/`, `/\d/`},
    {`/[^\W]/`, `/\w/`},
    {`/[^\S]/`, `/\s/`},
    {`/[^\n]/`, `/[^\n]/`},
    {`/[.]/`, `/\./`},
    {`/[\b]/`, `/[\b]/`},
    {`/(a)\1[0]/`, `/(a)\1[0]/`},
    {`/(?<n>a)\k<n>[0]/`, `/(?<n>a)\k<n>0/`},

    // Escapes that change nothing, except where a quantifier would arise.
    {`/\e\-/`, `/e-/`},
    {`/[\(\]\-\^]/`, `/[(\]^\-]/`},
    {`/\{/`, `/{/`},
    {`/\}/`, `/}/`},
    {`/a\{3/`, `/a{3/`},
    {`/a\{x}/`, `/a{x}/`},
    {`/a\{3}/`, `/a\{3}/`},
    {`/a\{3,4}/`, `/a\{3,4}/`},
    {`/a\{3\}/`, `/a{3\}/`},
    {`/a\{3,\}/`, `/a{3,\}/`},
    {`/a\{3,4\}/`, `/a{3,4\}/`},
    {`/a\{,4\}/`, `/a{,4}/`},

    // The order of a class and its ranges.
    {`/[\n\t]/`, `/[\t\n]/`},
    {`/[a^]/`, `/[a^]/`},
    {`/[-\w]/`, `/[\w-]/`},
    {`/[\cb\ca]/`, `/[\ca\cb]/`},
    {`/[a-gc]/`, `/[a-g]/`},
    {`/[a-ca]/`, `/[a-c]/`},
    {`/[aa-c]/`, `/[a-c]/`},
    {`/[a-de]/`, `/[a-e]/`},
    {`/[a-df]/`, `/[a-df]/`},
    {`/[ab-e]/`, `/[a-e]/`},
    {`/[ac-e]/`, `/[ac-e]/`},
    {`/[a-db-f]/`, `/[a-f]/`},
    {`/[a-cd-f]/`, `/[a-f]/`},
    {`/[a-ce-g]/`, `/[a-ce-g]/`},
    {`/[a-ea-c]/`, `/[a-e]/`},
    {`/[abcdef]/`, `/[a-f]/`},
    {`/[a\d-z]/`, `/[a\d-z]/`},
    {`/[\d-za]/`, `/[\d-za]/`},
    {`/[a-z\8]/`, `/[a-z\8]/`},

    // A class that holds another member.
    {`/[\S\w]/`, `/\S/`},
    {`/[\S\d]/`, `/\S/`},
    {`/[\D\W]/`, `/\D/`},
    {`/[\D\s]/`, `/\D/`},
    {`/[\w\d]/`, `/\w/`},
    {`/[\W\s]/`, `/\W/`},
    {`/[\d\s]/`, `/[\d\s]/`},
    {`/[\s ]/`, `/\s/`},
    {`/[\Sa]/`, `/\S/`},
    {`/[\d5]/`, `/\d/`},
    {`/[\Da]/`, `/\D/`},
    {`/[\w_]/`, `/\w/`},
    {`/[\W-]/`, `/\W/`},
    {`/[\sa]/`, `/[\sa]/`},
    {`/[\S ]/`, `/[\S ]/`},
    {`/[\d_]/`, `/[\d_]/`},
    {`/[\D5]/`, `/[\D5]/`},
    {`/[\Wa]/`, `/[\Wa]/`},
    {`/[\w\d-z]/`, `/[\w\d-z]/`},

    // Alternatives.
    {`/(ab|ab)/`, `/(ab)/`},
    {`/ab||cd|/`, `/ab||cd/`},
    {`/|/`, `/|/`},
    {`/a|b|c/`, `/[a-c]/`},
    {`/(?:a|c)/`, `/[ac]/`},
    {`/(a|[ce])/`, `/([ace])/`},
    {`/(a|\d|c)/`, `/([\dac])/`},
    {`/(a|\^|b)/`, `/([\^ab])/`},
    {`/(a|[c-e])/`, `/(a|[c-e])/`},
    {`/(a|[^ce])/`, `/(a|[^ce])/`},
    {`/(a|.|c)/`, `/(a|.|c)/`},
    {`/(a|\b|c)/`, `/(a|\b|c)/`},

    // Groups.
    {`/(?:)a/`, `/a/`},
    {`/a(?:)/`, `/a/`},
    {`/ab|(?:)/`, `/ab|/`},
    {`/(?:)/`, `/(?:)/`},
    {`/(?:)+/`, `/(?:)/`},
    {`/()a/`, `/()a/`},
    {`/(?:ab)c/`, `/abc/`},
    {`/x(?:ab)(?:cd)y/`, `/xabcdy/`},
    {`/(a)\1(?:0)/`, `/(a)\1(?:0)/`},
    {`/(?:b|cd)/`, `/b|cd/`},
    {`/a(?:b|cd)/`, `/a(?:b|cd)/`},
    {`/(?:a)+/`, `/a+/`},
    {`/(?:[a-d])+/`, `/[a-d]+/`},
    {`/(?:ab)+/`, `/(?:ab)+/`},
    {`/(?:a+)+/`, `/(?:a+)+/`},
    {`/(?!a)b(?=c)/`, `/(?!a)b(?=c)/`},

    // Sequences that repeat.
    {`/abcdeabcdeabcde/`, `/(?:abcde){3}/`},
    {`/abcde(?:abcde){2}/`, `/(?:abcde){3}/`},
    {`/e(?:abcde){2}/`, `/e(?:abcde){2}/`},
    {`/abcde(?:abcde){2}?/`, `/abcde(?:abcde){2}?/`},
    {`/(?:ab|c)(?:ab|c)(?:ab|c)/`, `/(?:ab|c){3}/`},
  } {
    got, err := regexOptimizeLiteral(row.literal, nil)
    if row.want == "" {
      if err == nil {
        t.Errorf("%s becomes %s, want a refusal", row.literal, got)
      }
      continue
    }
    if err != nil || got != row.want {
      t.Errorf("%s becomes %s, %v, want %s", row.literal, got, err, row.want)
    }
  }

  // Without the merge of quantifiers, the repeated sequence is a single group.
  literal, want := `/(?:ab|c)(?:ab|c){2}/`, `/(?:ab|c){3}/`
  if got, err := regexOptimizeLiteral(literal, map[string]bool{"quantifiersMerge": true}); err != nil || got != want {
    t.Errorf("%s becomes %s, %v, want %s", literal, got, err, want)
  }

  // A tree holds the alternatives beside the `a`. Its text gives the `a` to one.
  parts := func(body regexNode) regexNode {
    return &regexAlternativeNode{Expressions: []regexNode{simpleChar('a'), body}}
  }
  alternatives := &regexDisjunctionNode{Left: simpleChar('b'), Right: simpleChar('c')}
  for _, row := range []struct {
    body regexNode
    want bool
  }{
    {parts(alternatives), false},
    {parts(&regexGroupNode{Expression: alternatives}), true},
    {&regexDisjunctionNode{Left: parts(simpleChar('b')), Right: simpleChar('c')}, true},
  } {
    tree := &regexRegExpNode{Body: row.body}
    if text := regexGenerate(tree); regexTextMeans(text, tree) != row.want {
      t.Errorf("%s means its tree: %t, want %t", text, !row.want, row.want)
    }
  }

  for _, row := range []struct{ pattern, flags, want string }{
    {`[a-z0-9_]`, "gi", `\w`},
    {`[a-z0-9_]`, "g", `[a-z0-9_]`},
    {`[0-9](`, "", `[0-9](`},
    {`(?i:[0-9])`, "", `(?i:[0-9])`},
  } {
    if got := regexCleanRegexp(row.pattern, row.flags); got != row.want {
      t.Errorf("RegExp(%q, %q) gets %q, want %q", row.pattern, row.flags, got, row.want)
    }
  }
}
