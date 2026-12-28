package linthost

import "testing"

// TestUnicornConsistentAssertAgreesWithUpstream verifies
// `unicorn/consistent-assert` asks for `assert.ok(value)` in place of the bare
// call of the function that `node:assert` exports.
//
// The rule once reported `assert.equal`, which upstream never does, and passed
// `assert(value)`, the one form that upstream reports.
//
//  1. Call each import of that function, under its own and under another name.
//  2. Call a namespace, a type, another export, a parameter and a name that the
//     file does not import, and call members of the function.
//  3. Compare the reported names, and the source after the fix.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on parsed TypeScript, and its findings and the fixed text are compared.
// @evidence contracts/testing.md#independent-expectations The test file of eslint-plugin-unicorn 64.0.0 decides the authored rows.
// @evidence contracts/testing.md#distinguishing-cases Each passed form differs from a reported one in its import, its scope or one member.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornConsistentAssertAgreesWithUpstream(t *testing.T) {
  const rule = "unicorn/consistent-assert"
  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {rule, "import assert from 'node:assert'; assert(a);", []string{"assert"}},
    {rule, "import a, { strict as b, default as c } from 'node:assert'; import d, { strict as e, default as f } from 'assert'; a(z); b(z); c(z); d(z); e(z); f(z);", []string{"a", "b", "c", "d", "e", "f"}},
    {rule, "import g, { default as h } from 'node:assert/strict'; import i, { default as j } from 'assert/strict'; g(z); h(z); i(z); j(z);", []string{"g", "h", "i", "j"}},
    {rule, "import { strict } from 'assert'; strict(z); strict?.(z); ((strict))(z);", []string{"strict", "strict", "strict"}},

    {rule, "assert(a);", nil},
    {rule, "import assert from 'node:assert'; assert; assert.ok(a); assert.equal(a, b); f(assert); new assert(a);", nil},
    {rule, "import assert from 'node:assert'; function f(assert) { assert(a); }", nil},
    {rule, "import { strict } from 'node:assert/strict'; strict(a);", nil},
    {rule, "import { ok, 'strict' as b } from 'node:assert'; ok(a); b(a);", nil},
    {rule, "import * as assert from 'node:assert'; assert(a);", nil},
    {rule, "import type assert from 'node:assert'; import { type strict } from 'node:assert'; assert(a); strict(a);", nil},
    {rule, "import assert from 'power-assert'; assert(a);", nil},
    {rule, "const assert = require('node:assert'); assert(a);", nil},
  })
  assertFixSnapshot(t, rule,
    "import check from 'node:assert';\ncheck(a);\n(/* b */ check /* c */)?.(d, 'e');\n",
    "import check from 'node:assert';\ncheck.ok(a);\n(/* b */ check.ok /* c */)?.(d, 'e');\n")
}
