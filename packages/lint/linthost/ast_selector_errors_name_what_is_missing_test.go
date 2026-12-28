package linthost

import "testing"

// TestASTSelectorErrorsNameWhatIsMissing verifies the message and the place of
// every refusal of the selector language.
//
// A configured selector that does not parse stops the whole run, so the message is
// all a user has to find the mistake. `:has(A,)` passed although a list after a
// comma needs a selector.
//
//  1. Cut a selector off, or put a wrong character at each place of the grammar.
//  2. Parse it.
//  3. Require the exact message with the byte where the parser stopped.
//
// @evidence contracts/testing.md#behavioral-verification parseASTSelector refuses each authored text, and its whole message is compared.
// @evidence contracts/testing.md#independent-expectations Each text leaves the esquery grammar at the authored byte.
// @evidence contracts/testing.md#distinguishing-cases Each place of the grammar has a refusal of its own, for a missing part and for a wrong one, and TestASTSelectorsSelectByTheEsqueryGrammar holds the accepted neighbors.
// @evidence contracts/testing.md#execution-ownership Authored texts and one parser need no Program or process.
func TestASTSelectorErrorsNameWhatIsMissing(t *testing.T) {
  for source, want := range map[string]string{
    " ":                "selector must not be empty",
    "A)":               "selector byte 2: expected ','",
    "A,":               "selector byte 3: expected selector after ','",
    ",A":               "selector byte 1: expected selector atom",
    "!":                "selector byte 2: expected selector atom",
    "A >":              "selector byte 4: expected selector atom",
    "A]":               "selector byte 2: expected node type",
    "#":                "selector byte 2: expected node type",
    "[=1]":             "selector byte 2: expected attribute name",
    "[a":               "selector byte 3: unterminated attribute selector",
    "[a.]":             "selector byte 3: expected attribute operator",
    "[a:1]":            "selector byte 3: expected attribute operator",
    "[a!1]":            "selector byte 4: expected '=' after '!'",
    "[a=":              "selector byte 4: expected attribute value",
    "[a=]":             "selector byte 4: expected attribute value",
    "[a=1":             "selector byte 5: expected ']'",
    "[a=1.]":           "selector byte 6: invalid attribute value",
    "[a=.]":            "selector byte 5: invalid attribute value",
    "[a=type(string]":  "selector byte 16: invalid type() value",
    "[a=type()]":       "selector byte 9: invalid type() value",
    "[a<type(string)]": "selector byte 4: type() requires '=' or '!='",
    "[a='b":            "selector byte 6: unterminated string",
    "[a='b\\":          "selector byte 7: unterminated string escape",
    "[a=/b":            "selector byte 6: unterminated regular expression",
    "[a=/b\\/]":        "selector byte 9: unterminated regular expression",
    "[a=//]":           "selector byte 6: regular expression must not be empty",
    "[a</b/]":          "selector byte 4: regular expressions require '=' or '!='",
    "[a=/b/ii]":        "selector byte 9: duplicate regular-expression flag 'i'",
    ".":                "selector byte 2: expected field name",
    ":":                "selector byte 2: expected pseudo-selector name",
    ":nope":            "selector byte 6: unknown AST class \"nope\"",
    ":nth-child":       "selector byte 11: expected '('",
    ":nth-child(a)":    "selector byte 12: expected positive child index",
    ":nth-child(1":     "selector byte 13: expected ')'",
    ":not A":           "selector byte 5: expected '('",
    ":not()":           "selector byte 6: expected selector",
    ":not(A":           "selector byte 7: expected ')'",
    ":not(A,)":         "selector byte 8: expected selector after ','",
    ":not([])":         "selector byte 7: expected attribute name",
    ":has()":           "selector byte 6: expected selector",
    ":has(>)":          "selector byte 7: expected selector atom",
    ":has(A,)":         "selector byte 8: expected selector after ','",
    ":has(A":           "selector byte 7: expected ')'",
  } {
    if _, err := parseASTSelector(source); err == nil || err.Error() != want {
      t.Errorf("parseASTSelector(%q) = %v, want %s", source, err, want)
    }
  }
}
