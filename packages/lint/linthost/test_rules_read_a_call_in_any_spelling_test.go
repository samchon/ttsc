package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTestRulesReadACallInAnySpelling verifies the rules for test runners know a
// call behind brackets, type assertions and `this`.
//
// `test["only"]("a", f)`, `(test as any).only("a", f)` and
// `this.page.waitForTimeout(1)` had no chain at all, so no rule saw them
// (#2952).
//
//  1. Give each rule the spellings it missed beside the plain one.
//  2. Give it a member whose key the source does not tell, and a method of the
//     class around the call. Both must stay silent.
//  3. Compare the reported text of each source, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX and returns its findings.
// @evidence contracts/testing.md#independent-expectations ECMAScript makes `a["b"]` and `a.b` one member and TypeScript erases its assertions, so each reported row equals a plain call the documentation of its rule names.
// @evidence contracts/testing.md#distinguishing-cases Each reported spelling stands beside an unknown key, an own method or a table that must stay silent.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or an installed runner.
func TestTestRulesReadACallInAnySpelling(t *testing.T) {
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"jest/no-focused-tests", `test["only"]("a", f); (test as any).only("b", f); test!.only("c", f); (test satisfies T).only("d", f); test[mode]("only", f); this.test.only("e", f);`, []string{`test["only"]("a", f)`, `(test as any).only("b", f)`, `test!.only("c", f)`, `(test satisfies T).only("d", f)`}},
    // The call that takes the table declares no test, however it is spelled.
    {"jest/valid-title", `test["each"](rows)("", f); (test.each as any)(rows)("", f); test[mode]("", f); describe[mode]("", f);`, []string{`test["each"](rows)("", f)`, `(test.each as any)(rows)("", f)`}},
    {"vitest/no-focused-tests", `it["only"]("a", f); (suite as any).only("b", f); it[mode]("only", f);`, []string{`it["only"]("a", f)`, `(suite as any).only("b", f)`}},
    {"vitest/valid-title", `it["each"](rows)("", f); it[mode]("", f);`, []string{`it["each"](rows)("", f)`}},

    {"playwright/no-wait-for-timeout", `this.page.waitForTimeout(1); page["waitForTimeout"](2); page!.waitForTimeout(3); this.waitForTimeout(4); page[name](5);`, []string{`this.page.waitForTimeout(1)`, `page["waitForTimeout"](2)`, `page!.waitForTimeout(3)`}},
    {"playwright/no-nth-methods", `class Rows extends Base { read() { this.first(); super.nth(1); this.rows.last(); } } async () => { (await list()).nth(2); rows[index].first(); };`, []string{`this.rows.last()`, `(await list()).nth(2)`, `rows[index].first()`}},
    {"playwright/no-get-by-title", `this.getByTitle("a"); this.page.getByTitle("b");`, []string{`this.page.getByTitle("b")`}},
    {"playwright/no-element-handle", `this.elementHandle(); this.row.elementHandle();`, []string{`this.row.elementHandle()`}},
    {"playwright/no-force-option", `this.click({ force: true }); this.row.click({ "force": true });`, []string{`"force": true`}},
    {"playwright/no-networkidle", `this.goto("a", { waitUntil: "networkidle" }); this.page.goto("b", { waitUntil: 'networkidle' });`, []string{`'networkidle'`}},
    {"playwright/valid-describe-callback", `test.describe[mode]("a"); test["describe"]("b");`, []string{`test["describe"]("b")`}},

    {"cypress/no-assigning-return-values", `const a = cy["get"]("a"); const b = cy["stub"](); const c = cy[name]("c");`, []string{`a = cy["get"]("a")`}},
    // A chain of Cypress is no promise.
    {"promise/catch-or-return", `cy["get"]("a").then(f); (cy as any).get("b").then(f); cy[name]("c").then(f); p.then(f);`, []string{`p.then(f);`}},
    {"unicorn/no-array-for-each", `(React as any).Children.forEach(xs, f); this.R.forEach(f);`, []string{`this.R.forEach(f)`}},
    {"unicorn/no-array-callback-reference", `(React as any).Children.map(xs, f); this._.map(g);`, []string{`g`}},
  } {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSXFile(t, "/virtual/main.tsx", row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
}
