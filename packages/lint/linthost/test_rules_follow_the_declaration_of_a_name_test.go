package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTestRulesFollowTheDeclarationOfAName verifies the rules for Jest, Vitest,
// Playwright and Cypress ask where a file gets the name of a test function.
//
// They once compared the text alone. The `test` of `node:test` then had no
// assertion of Jest, and `const cy = cytoscape()` queued commands of Cypress. A
// focused test behind `import { it as check }` stayed silent.
//
//  1. Import each function from its tool, under another name and in a namespace.
//  2. Declare the same names for a function of another library.
//  3. Compare the reported texts, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TSX and returns its findings.
// @evidence contracts/testing.md#independent-expectations ECMAScript scoping and the documented exports of each package decide whose function every authored call runs.
// @evidence contracts/testing.md#distinguishing-cases Each call of the tool stands beside one of the same spelling that a file, a scope or another package declares.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or an installed runner.
func TestTestRulesFollowTheDeclarationOfAName(t *testing.T) {
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"jest/expect-expect", "import { test } from 'node:test'; test('a', () => { assert.ok(1); });", nil},
    {"jest/expect-expect", "import { test } from '@jest/globals'; test('a', () => { assert.ok(1); });", []string{"test('a', () => { assert.ok(1); })"}},
    {"jest/no-focused-tests", "import { it as check } from '@jest/globals'; check.only('a', f); check('b', f); it.only('c', f);", []string{"check.only('a', f)", "it.only('c', f)"}},
    {"jest/no-focused-tests", "import * as jest from '@jest/globals'; jest.test.only('a', f); jest.only('b', f);", []string{"jest.test.only('a', f)"}},
    {"jest/no-focused-tests", "const myTest = test.extend({}); myTest.only('a', f); const other = run({}); other.only('b', f);", []string{"myTest.only('a', f)"}},
    {"jest/no-focused-tests", "function test() {} test.only('a', f); it.only('b', f);", []string{"it.only('b', f)"}},
    {"jest/no-focused-tests", "{ const test = runner(); test.only('a', f); } test.only('b', f);", []string{"test.only('b', f)"}},
    {"jest/no-focused-tests", "declare const test: any; test.only('a', f);", []string{"test.only('a', f)"}},
    // A file of the project or a package of fixtures may hand the function on.
    {"jest/no-focused-tests", "import { test } from './fixtures'; import { it } from '@acme/fixtures'; import { describe } from '@playwright/test'; test.only('a', f); it.only('b', f); describe.only('c', f);", []string{"test.only('a', f)", "it.only('b', f)"}},
    {"jest/no-focused-tests", "import { test } from 'ava'; import { it } from 'uvu/assert'; test.only('a', f); it.only('b', f);", nil},

    {"vitest/no-focused-tests", "async function g() { const { test } = await import('vitest'); test.only('a', f); }", []string{"test.only('a', f)"}},
    {"vitest/no-focused-tests", "const run = slow ? test : test.skip; run.only('a', f); const mixed = slow ? test : other; mixed.only('b', f);", []string{"run.only('a', f)"}},
    {"vitest/no-focused-tests", "const { it } = globalThis; it.only('a', f); const { test } = state; test.only('b', f);", []string{"it.only('a', f)"}},
    // A condition or a table gives a function, which may wait in a variable. Only
    // the call of that function has a title and a callback.
    {"vitest/valid-title", "const run = test.skipIf(ci); run('', f); const cases = test.each(rows); cases('', f); describe.runIf(ci).each(rows)('', f);", []string{"run('', f)", "cases('', f)", "describe.runIf(ci).each(rows)('', f)"}},
    {"vitest/valid-describe-callback", "const run = describe.skipIf(ci); run('a', () => {}); run('b'); describe.skipIf(ci).each(rows)('c', (row) => {});", []string{"run('b')"}},
    {"jest/valid-title", "import { test } from 'bun:test'; test.skipIf(ci)('', f); test.if(ci)('', f); const cases = test.each; cases(rows)('', f);", []string{"test.skipIf(ci)('', f)", "test.if(ci)('', f)", "cases(rows)('', f)"}},
    {"jest/valid-describe-callback", "const run = describe.skipIf(ci); run('a', () => {}); run('b');", []string{"run('b')"}},
    {"jest/valid-title", "import { test } from 'bun:test'; const a = test.concurrentIf(ci); a('', f); const b = test.serialIf(ci); b('', f); const c = test.failingIf(ci); c('', f);", []string{"a('', f)", "b('', f)", "c('', f)"}},
    // A variable may also hold the member that makes the function.
    {"vitest/valid-describe-callback", "const { skipIf } = describe; const run = skipIf(ci); run('a', () => {}); run('b');", []string{"run('b')"}},
    {"vitest/valid-title", "const cases = test.each; const run = cases(rows); run('', f); cases(rows)('', g);", []string{"run('', f)", "cases(rows)('', g)"}},
    {"jest/valid-describe-callback", "const { each } = describe; const run = each(rows); run('a', (row) => {}); run('b');", []string{"run('b')"}},
    // The runner hands its own `expect` to the callback.
    {"vitest/valid-expect", "test('a', ({ expect }) => { expect(b); }); test('c', ({ check: expect }) => { expect(d); });", []string{"expect(b)"}},

    {"playwright/no-focused-test", "import { test as base } from '@playwright/test'; const test = base.extend({}); test.only('a', f); base.only('b', f);", []string{"test.only('a', f)", "base.only('b', f)"}},
    {"playwright/no-focused-test", "import check from '@playwright/test'; check.describe.only('a', f);", []string{"check.describe.only('a', f)"}},
    {"playwright/no-focused-test", "import { test } from 'vitest'; test.only('a', f);", nil},
    {"playwright/no-focused-test", "import { test as first, mergeTests } from '@playwright/test'; const test = mergeTests(first, second); test.only('a', f);", []string{"test.only('a', f)"}},

    {"cypress/no-assigning-return-values", "const cy = cytoscape(); const n = cy.nodes();", nil},
    {"cypress/no-pause", "const a = cy.get('a'); a.pause(); const b = player(); b.pause();", []string{"a.pause()"}},
    {"cypress/no-async-tests", "import { it } from 'mocha'; import { specify } from 'vitest'; it('a', async () => {}); specify('b', async function () {});", []string{"async () => {}"}},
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
