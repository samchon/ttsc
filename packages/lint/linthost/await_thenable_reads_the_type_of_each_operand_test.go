package linthost

import (
  "slices"
  "testing"
)

// TestAwaitThenableReadsTheTypeOfEachOperand verifies the rule reports an
// operand only when no part of its type can be awaited, and names a Promise
// constructor by its type.
//
// An aggregator is found by the type of its object. A subtype of the native
// constructor gives the same Promise, and another object with an `all` method
// gives none.
//
//  1. Run the rule on each authored text.
//  2. Compare the reported texts, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule on a checked Program and returns its findings.
// @evidence contracts/testing.md#independent-expectations The rule documentation of typescript-eslint and the thenable contract of ECMAScript decide each row.
// @evidence contracts/testing.md#distinguishing-cases Each reported operand stands beside one whose type can hold a Promise or whose object is no Promise constructor.
// @evidence contracts/testing.md#execution-ownership Every row checks one text held in memory by the lint Go process.
func TestAwaitThenableReadsTheTypeOfEachOperand(t *testing.T) {
  for _, row := range []struct {
    source string
    want   []string
  }{
    {
      "declare const a: string | number; declare const b: Promise<1> | Promise<2>; declare const c: number | Promise<1>; async function f() { await a; await b; await c; }",
      []string{"await a"},
    },
    {
      "declare const a: { then(...args: any): void }; declare const b: { then(...args: Array<() => void>): void }; async function f() { await a; await b; }",
      []string{"await a"},
    },
    {
      "async function f<T, U extends AsyncIterable<1>>(a: T, b: U) { for await (const x of a) {} for await (const x of b) {} }",
      []string{"a"},
    },
    {
      "declare const a: PromiseConstructor & { tag: 1 }; declare const b: PromiseConstructor | typeof a; interface Own extends PromiseConstructor { own: 1 } declare const c: Own; a.all([1]); b.all([2]); c.all([3]); function f<T extends PromiseConstructor>(d: T) { d.all([4]); }",
      []string{"1", "2", "3", "4"},
    },
    {
      "class Base {} class Own extends Base { all(x: unknown) {} } declare const a: Own; declare const b: any; declare const c: { tag: 1 } & { all(x: unknown): void }; declare const d: PromiseConstructor | { all(x: unknown): void }; a.all([1]); b.all([1]); c.all([1]); d.all([1]);",
      nil,
    },
    {
      "declare const a: { [Symbol.iterator](): number }; declare const b: Iterable<number>; Promise.all(a); Promise.all(b);",
      []string{"b"},
    },
    // The type behind an indexed access or a conditional type decides, as it does
    // behind a type parameter.
    {
      "async function f<T extends { k: number }>(t: T) { await t['k']; } async function g<T extends { k: Promise<1> }>(t: T) { await t['k']; }",
      []string{"await t['k']"},
    },
    {
      "function f<T extends { k: number[] }>(a: T) { Promise.all(a['k']); } function g<T extends { k: Promise<1>[] }>(b: T) { Promise.all(b['k']); }",
      []string{"a['k']"},
    },
  } {
    _, _, findings := runRuleFindingsSnapshot(t, "typescript/await-thenable", row.source, nil)
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%q reports %q, want %q", row.source, got, row.want)
    }
  }
}
