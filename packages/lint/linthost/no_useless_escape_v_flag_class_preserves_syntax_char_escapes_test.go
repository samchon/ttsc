package linthost

import "testing"

// TestNoUselessEscapeVFlagClassPreservesSyntaxCharEscapes verifies the rule
// leaves ClassSetSyntaxCharacter escapes inside a `v`-flag regex character
// class untouched.
//
// Pins issue #607: the in-class allowlist was flag-blind, so the autofix
// deleted the load-bearing backslash in `/[\(]/v`, producing `/[(]/v` — a
// `SyntaxError: Invalid character in character class`. In `v` (unicodeSets)
// mode `( ) [ ] { } / | -` stay meaningful inside `[...]`, so their escapes are
// required; ESLint switches to REGEX_CLASSSET_CHARACTER_ESCAPES on that flag.
// The negative twins prove the fix stayed narrow: a `u`-flag class still strips
// `\(` (a bare `(` is legal there), and the raw `v`-mode token
// (`\a`) is still reported and edited rather than blanket-skipped. That token
// is not valid ECMAScript Unicode-mode identity-escape syntax; this control
// exercises the lint edit policy without certifying regex admission or meaning.
//
//  1. Assert the seven authored ClassSetSyntaxCharacter escapes in `v` report
//     nothing (no finding, no corrupting fix).
//  2. Assert the `u`-flag twin still fixes `/[\(]/u` to `/[(]/u`.
//  3. Assert the malformed raw `/[\a]/v` control still edits to `/[a]/v`.
//  4. Decide by what surrounds the backslash (#2374): nested classes, reserved
//     double punctuators, quantifier braces, unfinished escapes and JSX
//     attribute strings, each beside a neighbor whose escape stays useless.
//
// @evidence contracts/testing.md#behavioral-verification Seven Unicode-set syntax-character tokens produce no findings; the u-paren and malformed raw v-a controls apply edits and compare complete literal output bytes.
// @evidence contracts/testing.md#independent-expectations ECMAScript v class grammar requires the seven punctuation escapes; independently authored u/v output bytes pin the edit policy. The v-a input is not a grammar-valid identity escape, and this body does not certify admission or runtime equivalence.
// @evidence contracts/testing.md#distinguishing-cases Seven retained escapes, the legal u-paren control and malformed raw v-a edit control distinguish flag-sensitive retention from a blanket v-mode exemption.
// @evidence contracts/testing.md#execution-ownership This Test registers the seven retained characters and two fixer controls with t.Run; assertRuleSkipsSource owns allowance and assertFixSnapshot applies the actual edits against independently authored output. All execute in the lint Go process without installing consumers or building/launching a native product host.
func TestNoUselessEscapeVFlagClassPreservesSyntaxCharEscapes(t *testing.T) {
  // `( ) [ { } | /` gain meaning only through the `v` flag; `]` and `-` are
  // meaningful in any character class and are covered by the base allowlist.
  for _, ch := range []string{"(", ")", "[", "{", "}", "|", "/"} {
    source := "const re = /[\\" + ch + "]/v;\n"
    t.Run("v-flag keeps \\"+ch, func(t *testing.T) {
      assertRuleSkipsSource(t, "no-useless-escape", source)
    })
  }

  // u-mode: `(` in a character class is legal, so the escape is still useless
  // and the fix must still strip it.
  t.Run("u-flag class still strips redundant paren escape", func(t *testing.T) {
    assertFixSnapshot(
      t,
      "no-useless-escape",
      "const re = /[\\(]/u;\n",
      "const re = /[(]/u;\n",
    )
  })

  // v-mode is not a blanket skip: the raw `\a` token is still reported
  // and edited; its input grammar validity is not asserted.
  t.Run("v-flag class still strips a genuinely useless escape", func(t *testing.T) {
    assertFixSnapshot(
      t,
      "no-useless-escape",
      "const re = /[\\a]/v;\n",
      "const re = /[a]/v;\n",
    )
  })

  // What surrounds a backslash decides too. An empty `fixed` means the escape is
  // needed and stays unreported.
  for _, tc := range []struct{ name, source, fixed string }{
    {"nested class ends before its owner", `const re = /[[a]\q{bc}]/v;`, ""},
    {"nested class still strips", `const re = /[[a]\.]/v;`, `const re = /[[a].]/v;`},
    {"a bracket in a u class does not nest", `const re = /[[\.]\./u;`, `const re = /[[.]\./u;`},
    {"pair opened by the escape", `const re = /[\&&]/v;`, ""},
    {"pair closed by the escape", `const re = /[&\&]/v;`, ""},
    {"lone double punctuator", `const re = /[\&a]/v;`, `const re = /[&a]/v;`},
    {"pair outside a class", `const re = /\&&/v;`, `const re = /&&/v;`},
    {"pair without the flag", `const re = /[\&&]/u;`, `const re = /[&&]/u;`},
    {"comma without a lower bound", `const re = /a{\,2}/;`, `const re = /a{,2}/;`},
    {"comma without a closing brace", `const re = /a{1\,b}/;`, `const re = /a{1,b}/;`},
    {"comma braces in a class", `const re = /[{1\,2}]/;`, `const re = /[{1,2}]/;`},
    {"dash at the start of a class", `const re = /[\-a]/;`, `const re = /[-a]/;`},
    {"dash at the end of a class", `const re = /[a\-]/u;`, `const re = /[a-]/u;`},
    {"dash between characters", `const re = /[a\-b]|[^\-a]/;`, ""},
    {"dash in a v class", `const re = /[\-a]|[a\-]/v;`, ""},
    {"caret at the start of a class", `const re = /a[\^b]|[[\^b]]/v;`, ""},
    {"caret pair in a v class", `const re = /[a\^^]/v;`, ""},
    {"lone caret in a v class", `const re = /[a\^b]/v;`, `const re = /[a^b]/v;`},
    {"caret behind the start", `const re = /[a\^]/;`, `const re = /[a^]/;`},
    {"caret in a negated class", `const re = /[^\^]/;`, `const re = /[^^]/;`},
    {"caret behind the negation of a v class", `const re = /[^\^a]/v;`, `const re = /[^^a]/v;`},
    {"caret pair in a negated v class", `const re = /[^a^\^]/v;`, ""},
    {"dash outside a class", `const re = /a\-b/;`, `const re = /a-b/;`},
    {"q without the v flag", `const re = /[\q]/;`, `const re = /[q]/;`},
    {"hex digit behind a finished escape", `const re = /\x41\a/;`, `const re = /\x41a/;`},
    {"other letter behind an unfinished escape", `const re = /\x4\g/;`, `const re = /\x4g/;`},
    {"hex digit behind an escaped backslash", `const re = /\\x4\a/;`, `const re = /\\x4a/;`},
    {"second hex digit behind a kept escape", `const re = /\x\a\e/;`, `const re = /\x\ae/;`},
    {"expression in a JSX attribute", `const el = <input pattern={"\-"} />;`, `const el = <input pattern={"-"} />;`},
    {"JSX attribute string", `const el = <input pattern="\d+\.\d" title='\a' />;`, ""},
  } {
    t.Run(tc.name, func(t *testing.T) {
      _, _, findings := runRuleFindingsSnapshotFile(t, "no-useless-escape", "main.tsx", tc.source, nil)
      if tc.fixed == "" {
        if len(findings) != 0 {
          t.Fatalf("a needed escape is reported: %+v", findings)
        }
        return
      }
      if got, applied := applyFindingFixesToText(tc.source, findings); applied != 1 || got != tc.fixed {
        t.Fatalf("applied=%d\nwant %q\ngot  %q", applied, tc.fixed, got)
      }
    })
  }
  // Without the backslash these would be a quantifier, a hexadecimal, a Unicode
  // or a control escape.
  for _, source := range []string{
    `const re = /a{1\,2}/;`, `const re = /a{12\,}/;`, `const re = /\x4\a/;`,
    `const re = /\u004\a/;`, `const re = /\c\a/;`, `const re = /[\c\_]/;`,
  } {
    t.Run("no fix "+source, func(t *testing.T) {
      assertReportOnlySnapshot(t, "no-useless-escape", source)
    })
  }
}
