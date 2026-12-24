package linthost

import "testing"

// TestUnicornNoTypeofUndefinedSkipsUpstreamValidForms verifies the negative
// controls for the authored reporting guards: each listed form must
// produce zero findings.
//
// Each guard has a way to over-match. The `typeof` must be the LEFT operand, so
// the reversed `"undefined" === typeof a.b` is skipped; the right side must be a
// string Literal, so a template literal and an identifier are skipped; the value
// must be `"undefined"`, so `"string"` is skipped; the operator must be an
// equality, so `>` is skipped; a non-`typeof` left (`void`, unary `+`, `++`,
// postfix `++`, a bare member) never matches; and a global operand is skipped by
// default because rewriting `typeof window === "undefined"` to `window ===
// undefined` throws a ReferenceError when the global is undeclared. `window`,
// `globalThis`, an undeclared `foo` and a name that only an ambient declaration
// promises cover that guard.
//
//  1. Enable unicorn/no-typeof-undefined on one source stacking every
//     authored negative shape.
//  2. Run the rule over it.
//  3. Assert the rule reports nothing.
//
// @evidence contracts/testing.md#behavioral-verification assertRuleSkipsSource requires zero findings for the complete authored guard matrix.
// @evidence contracts/testing.md#independent-expectations The independently authored negative forms specify left-operand, string-literal, equality and local-binding requirements rather than reading production match results.
// @evidence contracts/testing.md#distinguishing-cases Reversed operands, template/other-string/identifier targets, relational operators, other unary/update/plain expressions, bare typeof and unresolved/window/globalThis operands do not report; TestUnicornNoTypeofUndefinedFixRewritesComparisons owns local equality positives.
// @evidence contracts/testing.md#execution-ownership TestUnicornNoTypeofUndefinedSkipsUpstreamValidForms is a discoverable Go unit host; owning checker-backed engine operations run its literal fixtures in the shared process without installation, native builds or product children. Local table/helper failures retain the source, expected replacement or option payload identity.
func TestUnicornNoTypeofUndefinedSkipsUpstreamValidForms(t *testing.T) {
  source := "declare const a: { b: unknown };\n" +
    "const UNDEFINED = \"undefined\";\n" +
    "\n" +
    "// The `typeof` must be the left operand.\n" +
    "\"undefined\" === typeof a.b;\n" +
    "// A template literal is a TemplateLiteral, never a string Literal.\n" +
    "typeof a.b === `undefined`;\n" +
    "// The right operand is a string, but not \"undefined\".\n" +
    "typeof a.b === \"string\";\n" +
    "// The right operand is an identifier, not a literal.\n" +
    "typeof a.b === UNDEFINED;\n" +
    "// A relational operator is not an equality comparison.\n" +
    "typeof a.b > \"undefined\";\n" +
    "// No `typeof` on the left.\n" +
    "a.b === \"undefined\";\n" +
    "void a.b === \"undefined\";\n" +
    "+a.b === \"undefined\";\n" +
    "++a.b === \"undefined\";\n" +
    "a.b++ === \"undefined\";\n" +
    "foo === undefined;\n" +
    "// A bare `typeof` with no comparison.\n" +
    "typeof a.b;\n" +
    "// Globals are skipped by default: rewriting them can throw.\n" +
    "typeof foo === \"undefined\";\n" +
    "typeof window === \"undefined\";\n" +
    "typeof globalThis === \"undefined\";\n" +
    "// An ambient name, such as one a bundler defines, can be absent as well.\n" +
    "declare const DEFINED: unknown;\n" +
    "typeof DEFINED === \"undefined\";\n"
  assertRuleSkipsSource(t, "unicorn/no-typeof-undefined", source)
}
