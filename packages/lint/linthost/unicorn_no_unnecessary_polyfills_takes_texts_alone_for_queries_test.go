package linthost

import "testing"

// TestUnicornNoUnnecessaryPolyfillsTakesTextsAloneForQueries verifies that a
// `targets` list with anything but texts in it names no targets.
//
// Browserslist throws on such a list, and upstream stays silent then. A `null`
// read as an empty query would leave the other queries in force and report an
// import for targets the author did not state.
//
//  1. Report `object-assign` for a list that holds one query, and for one with
//     an empty query beside it.
//  2. Put `null` and a list beside the same query.
//  3. Require no finding for each.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule with each option on parsed source, and the case compares its findings.
// @evidence contracts/testing.md#independent-expectations Browserslist reads the length of each query, which throws for null, cuts it with a method of texts, which throws for a list, and skips a query of length zero; the rule of upstream catches the error and returns.
// @evidence contracts/testing.md#distinguishing-cases One query decides alone and beside an empty one, so only the value that is no text can silence the rule.
// @evidence contracts/testing.md#execution-ownership Each row parses one text in the lint Go process, without a project of its own.
func TestUnicornNoUnnecessaryPolyfillsTakesTextsAloneForQueries(t *testing.T) {
  const source = `require("object-assign")`
  for _, options := range []string{`{"targets":["node 22"]}`, `{"targets":["node 22",""]}`} {
    assertPolyfillReports(t, source, options, polyfillMessageBuiltIn)
  }
  for _, options := range []string{`{"targets":["node 22",null]}`, `{"targets":["node 22",["node 22"]]}`} {
    assertPolyfillClean(t, source, options)
  }
}
