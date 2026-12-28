package linthost

import "testing"

// TestGetterReturnAndNoFallthroughAgreeOnTheEndOfStatements verifies that both
// rules find the same answer to whether control reaches the end of a list of
// statements.
//
// Each rule once had an analysis of its own for this question, and they differed
// on a `catch` that nothing enters and on an `if` with a literal condition.
//
//  1. Put each list of statements into a getter and into a `case` before another.
//  2. Require a finding of both rules where the end can be reached, and of none
//     where it cannot.
//  3. Require one of `getter-return` alone for a `return` without a value.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs both registered rules on parsed TypeScript, and only the number of findings is compared.
// @evidence contracts/testing.md#independent-expectations The completion of statements in ECMAScript decides every row, with a loop condition folded only when it is a literal, as in the code path analysis of ESLint.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows differ in one jump, condition, clause or block that opens or closes the last path to the end.
// @evidence contracts/testing.md#execution-ownership Every row parses two short texts in the lint Go process without a Program.
func TestGetterReturnAndNoFallthroughAgreeOnTheEndOfStatements(t *testing.T) {
  reports := func(rule, source string) bool {
    _, _, findings := runRuleFindingsSnapshot(t, rule, source, nil)
    return len(findings) != 0
  }
  for _, row := range []struct {
    statements string
    ends       bool
  }{
    {"d();", true},
    {"return 1;", false},
    {"throw e;", false},
    {"{ return 1; }", false},
    {"if (c) return 1;", true},
    {"if (c) return 1; else throw e;", false},
    {"if (c) return 1; else d();", true},
    {"if (true) return 1;", true},
    {"if (false) d(); else return 1;", true},

    {"while (true) {}", false},
    {"while (true) { if (c) break; }", true},
    {"while (c) { return 1; }", true},
    {"while (false) { return 1; }", true},
    {"do { return 1; } while (c);", false},
    {"do { if (c) continue; return 1; } while (c);", true},
    {"do { if (c) continue; return 1; } while (true);", false},
    {"for (;;) { return 1; }", false},
    {"for (; 1; ) {}", false},
    {"for (; c; ) { return 1; }", true},
    {"for (const a of b) { return 1; }", true},
    {"for (const a in b) { return 1; }", true},

    {"a: { if (c) break a; return 1; }", true},
    {"a: { if (c) throw e; return 1; }", false},
    {"a: for (;;) { for (;;) { break a; } }", true},
    {"a: for (;;) { for (;;) { continue a; } }", false},

    {"switch (e) { case 1: return 1; default: return 2; }", false},
    {"switch (e) { case 1: return 1; }", true},
    {"switch (e) { default: return 2; case 1: break; }", true},
    {"switch (e) {}", true},

    {"try { d(); } finally { return 1; }", false},
    {"try { return 1; } finally { d(); }", false},
    {"try { return d(); } catch { return 2; }", false},
    {"try { return d(); } catch {}", true},
    {"try { return 1; } catch { d(); }", false},
    {"try { d(); } catch { return 2; }", true},
    {"try { throw e; } catch { return 2; }", false},
    {"try { for (;;) {} } finally { d(); }", false},
  } {
    if got := reports("getter-return", "class A { get g() { "+row.statements+" } }"); got != row.ends {
      t.Errorf("getter-return on %q reports: %t, want %t", row.statements, got, row.ends)
    }
    if got := reports("no-fallthrough", "function f() { switch (g) { case 1: "+row.statements+"\ncase 2: h(); } }"); got != row.ends {
      t.Errorf("no-fallthrough on %q reports: %t, want %t", row.statements, got, row.ends)
    }
  }

  // It leaves the `case`, and the getter without a value.
  if !reports("getter-return", "class A { get g() { return; } }") {
    t.Error("getter-return passes a return without a value")
  }
  if reports("no-fallthrough", "function f() { switch (g) { case 1: return;\ncase 2: h(); } }") {
    t.Error("no-fallthrough reports a return without a value")
  }
}
