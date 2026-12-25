package linthost

import "testing"

// TestUnicornEditsSeeThePlaceBehindParenthesesAndAssertions verifies an edit of
// unicorn/consistent-destructuring and unicorn/better-regex depends on the place
// of the value, whatever parentheses and type assertions stand around it (#2937).
//
// `(foo.a as any) = 1` was offered `(a as any) = 1`, which writes the constant,
// `foo.a!()` was offered `a!()`, which loses `this`, and the fix of
// `(/[0-9]/).source` changed the string that the program reads.
//
//  1. Write, call, construct and tag a destructured property behind a wrapper.
//     Require silence, and also for a read after such a write.
//  2. Read it behind the same wrappers, and in front of the write. Require the
//     exact suggestion.
//  3. Read `source` and `toString` of a pattern in parentheses. Require a finding
//     without a fix, and the exact fix where only its matching counts.
//  4. Fix the string of a constructor in parentheses, which stay.
//
// @evidence contracts/testing.md#behavioral-verification Engine findings, their suggestions and the applied fixes are compared, the first rule with the checker of an in-memory Program.
// @evidence contracts/testing.md#independent-expectations Each authored output is the source with the same runtime behavior, which a constant, a lost receiver or another `source` string does not have.
// @evidence contracts/testing.md#distinguishing-cases The same wrapper stands around a write and a read, and around a pattern whose text is read and one that is matched.
// @evidence contracts/testing.md#execution-ownership In-memory sources run in the lint Go process without a disk project.
func TestUnicornEditsSeeThePlaceBehindParenthesesAndAssertions(t *testing.T) {
  const rule, head = "unicorn/consistent-destructuring", "declare let foo: any;\nconst { a } = foo;\n"
  for _, statement := range []string{
    "(foo.a as any) = 1;\n",
    "foo.a!++;\n",
    "--(foo.a);\n",
    "delete (foo.a as any);\n",
    "[foo.a as any] = [1];\n",
    "for (foo.a! of [1]) {}\n",
    "foo.a!();\n",
    "new (foo.a as any)();\n",
    "(foo.a as any)`b`;\n",
    "(foo.a as any) = 1;\nvoid foo.a;\n",
  } {
    if _, _, findings := runRuleFindingsSnapshot(t, rule, head+statement, nil); len(findings) != 0 {
      t.Errorf("%q has %d findings, want none", statement, len(findings))
    }
  }
  const title = "Replace `foo.a` with destructured property `a`."
  assertSuggestionSnapshot(t, rule, head+"void (foo.a as any);\n", title, head+"void (a as any);\n")
  assertSuggestionSnapshot(t, rule, head+"void [foo.a!];\n", title, head+"void [a!];\n")
  assertSuggestionSnapshot(t, rule, head+"void foo.a;\n(foo.a as any) = 1;\n", title, head+"void a;\n(foo.a as any) = 1;\n")

  assertNoFixSnapshot(t, "unicorn/better-regex", "f((/[0-9]/).source, ((/[0-9]/)).toString());\n")
  assertFixSnapshot(t, "unicorn/better-regex", "(/[0-9]/).test(\"x\");\n", "(/\\d/).test(\"x\");\n")
  assertFixSnapshot(t, "unicorn/better-regex", "new RegExp((\"[0-9]\"), (\"i\"));\n", "new RegExp((\"\\\\d\"), (\"i\"));\n")
}
