package linthost

import (
  "reflect"
  "testing"
)

// TestRulesPassCorrectCodeThatLooksLikeAFault verifies eleven rules leave code
// alone that only resembles what they reject.
//
// Each of them once reported it, and the advice was wrong: `Math.min` throws for
// a bigint, `Blob#text()` reads UTF-8 only, a koa application has no
// `addEventListener`, and dropping `B.Box` from `make<B.Box>()` changes the type.
//
//  1. Give each rule the correct code beside the fault it resembles.
//  2. Compare the reported text of each source, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on a parsed or checked source and returns its findings.
// @evidence contracts/testing.md#independent-expectations The semantics of ECMAScript, TypeScript and the web platform, and the matchers of Jest and Jasmine, decide every authored row.
// @evidence contracts/testing.md#distinguishing-cases Each correct form stands in one row with a fault that differs in the type, the argument, the key or the matcher.
// @evidence contracts/testing.md#execution-ownership Every row checks one text in the lint Go process, with an in-memory project where the rule needs types.
func TestRulesPassCorrectCodeThatLooksLikeAFault(t *testing.T) {
  const library = "import { screen, waitFor } from '@testing-library/react'; "
  for _, row := range []struct {
    rule, file, source string
    want               []string
  }{
    {"testing-library/await-async-queries", "main.tsx", library + "test('t', () => { expect(screen.findByText('a')).resolves.toBe(b); (expect(screen.findByText('c')) as any).rejects.toThrow(); expectAsync(screen.findByText('d')).toBeResolved(); expect(screen.findByText('e')).toBe(f); other(screen.findByText('g')).resolves; });", []string{"screen.findByText('e')", "screen.findByText('g')"}},
    {"testing-library/await-async-utils", "main.tsx", library + "test('t', () => { expect(waitFor(a)).resolves.toBe(b); expect(waitFor(c)).toBe(d); });", []string{"waitFor(c)"}},

    {"typescript/no-unnecessary-type-arguments", "main.ts", "namespace A { export interface Box { value: any } }\nnamespace B { export interface Box { value: string } }\nfunction make<T = A.Box>(value?: T): T | undefined { return value; }\nexport const values = [make<B.Box>(), make<A.Box>()];\n", []string{"A.Box"}},
    {"typescript/prefer-string-starts-ends-with", "main.ts", "export const f = (s: string) => [s.lastIndexOf('ab') === s.length - 'a b'.length, s.lastIndexOf('a b') === s.length - 'a b'.length, s.indexOf('c', s . length - 'c'.length) === - 1];\n", []string{"s.lastIndexOf('a b') === s.length - 'a b'.length", "s.indexOf('c', s . length - 'c'.length) === - 1"}},
    {"typescript/no-invalid-void-type", "main.ts", "export const f = (x: unknown): x is void => x === undefined; export let g: void;", []string{"void"}},

    {"unicorn/no-unused-properties", "main.ts", "export {};\ndeclare const c: 'b';\ndeclare function f(...values: unknown[]): void;\nconst a = { b: 1 };\nconst { [c]: d } = a;\nlet g: number;\nconst h = { b: 1 };\n({ [c]: g } = h);\nconst i = { b: 1, e: 2 };\nconst { ['b']: j } = i;\nf(d, g, j);\n", []string{"e: 2"}},

    {"unicorn/prefer-array-index-of", "main.ts", "a.findIndex(async (b) => b === 1); a.findIndex(function* (b) { return b === 1; }); a.findIndex((b = 1) => b === 1); a.findIndex((b) => b === 1);", []string{"a.findIndex((b) => b === 1)"}},

    {"unicorn/prefer-add-event-listener", "main.ts", "import Koa from 'koa'; const a = new Koa(); a.onerror = f;", nil},
    {"unicorn/prefer-add-event-listener", "main.ts", "const a = require('sax').parser(); a.onerror = f;", nil},
    {"unicorn/prefer-add-event-listener", "main.ts", "import a from 'koala'; load('sax'); a.onerror = f;", []string{"a.onerror = f"}},
    {"unicorn/prefer-blob-reading-methods", "main.ts", "a.readAsText(b, 'latin1'); a.readAsText(...b); a.readAsText(); a?.readAsText(b); a.readAsText?.(b); a.readAsText(b); a.readAsArrayBuffer(b);", []string{"a.readAsText(b)", "a.readAsArrayBuffer(b)"}},

    {"unicorn/prefer-math-min-max", "main.ts", "function a(b: string, c: string) { return b < c ? b : c; } function d(e: Date, f: Date) { return e > f ? e : f; } function g(h: bigint) { return h < i ? h : i; } function j(k = 'l') { return k < m ? k : m; }", nil},
    {"unicorn/prefer-math-min-max", "main.ts", "const a = 'b'; c = a < d ? a : d; const e = new Date(); c = e < d ? e : d; c = BigInt(1) < d ? BigInt(1) : d; c = f < 'g' ? f : 'g';", nil},
    {"unicorn/prefer-math-min-max", "main.ts", "function a(b: number, c: Number) { return b < c ? b : c; } const d = 1; e = d < f ? d : f; e = (g as string) < h ? g : h; e = (g as number) < h ? g : h; e = g! > h ? g : h;", []string{"b < c ? b : c", "d < f ? d : f", "(g as number) < h ? g : h", "g! > h ? g : h"}},
    {"unicorn/prefer-math-trunc", "main.ts", "~~~a; ~~(~~b);", []string{"~~a", "~~b"}},
  } {
    _, _, findings := runRuleFindingsSnapshotFile(t, row.rule, row.file, row.source, nil)
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s reports %q in %q, want %q", row.rule, got, row.source, row.want)
    }
  }
}
