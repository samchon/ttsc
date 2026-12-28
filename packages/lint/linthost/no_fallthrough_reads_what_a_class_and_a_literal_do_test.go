package linthost

import (
  "testing"
)

// TestNoFallthroughReadsWhatAClassAndALiteralDo verifies the end of a case is
// reachable exactly when a throw, a label or a loop test can reach it.
//
// A `catch` that lets the case go on is reached only by a throw. A class
// declaration runs its decorators and its superclass, and no type it names.
//
//  1. Put each body in front of a second case.
//  2. Run the rule and look for the report on the second case.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the registered rule on parsed text and returns its findings.
// @evidence contracts/testing.md#independent-expectations ECMAScript evaluation order and the values of its literals decide each row.
// @evidence contracts/testing.md#distinguishing-cases Each body that spills stands beside one that differs in one modifier, clause, label or digit.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestNoFallthroughReadsWhatAClassAndALiteralDo(t *testing.T) {
  for _, row := range []struct {
    body  string
    falls bool
  }{
    {"try { class A { @run m() {} } return; } catch {}", true},
    {"try { class A { m() {} } return; } catch {}", false},
    {"try { class A extends B {} return; } catch {}", true},
    {"try { class A implements B {} return; } catch {}", false},
    {"try { class A { [key: string]: unknown } return; } catch {}", false},

    {"x: switch (b) { default: break x; }", true},
    {"x: switch (b) { default: return; }", false},

    {"while (0x0an) {}", false},
    {"while (0x00n) {}", true},
    {"while (0b1n) {}", false},
    {"while (0o0n) {}", true},

    {"b();\u00a0// falls through", false},
    {"b();\u00a0// goes on", true},
  } {
    source := "function f() { switch (a) { case 1: " + row.body + "\ncase 2: c(); } }"
    _, findings := lintNoFallthrough(t, source, "")
    if got := len(findings) == 1; got != row.falls || len(findings) > 1 {
      t.Errorf("%q reports %d findings, want a report: %t", row.body, len(findings), row.falls)
    }
  }
}
