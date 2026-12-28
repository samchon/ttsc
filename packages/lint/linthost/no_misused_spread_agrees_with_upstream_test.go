package linthost

import (
  "slices"
  "strings"
  "testing"
)

// TestNoMisusedSpreadAgreesWithUpstream verifies that
// `typescript/no-misused-spread` tells by its type what a spread copies.
//
// The rule once knew literals alone, so `{ ...map }` and `[...text]` passed. It
// reported the spread of an object literal into a list instead, which the
// compiler refuses by itself.
//
//  1. Accept each spread that copies what it seems to.
//  2. Report the others by the sort of their value, in a list, a call, an object
//     and JSX attributes.
//
// @evidence contracts/testing.md#behavioral-verification The production cycle runs the rule over a checked Program, and its messages and reported texts are compared.
// @evidence contracts/testing.md#independent-expectations The test file of typescript-eslint 8.77.0 decides the rows. The types come from TypeScript's own library and from declarations in the row.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows put a harmless value beside one that differs in its type or its place.
// @evidence contracts/testing.md#execution-ownership Every row checks one file of a project that exists in memory, in the lint Go process.
func TestNoMisusedSpreadAgreesWithUpstream(t *testing.T) {
  const rule = "typescript/no-misused-spread"
  // Each sort is a part of its message.
  const (
    text, promise, function, mapped    = "on a string", "await the promise", "call the function", "`Object.fromEntries(map)`"
    list, iterable, instance, itsClass = "a list of indices", "an Iterable", "class instances", "class declarations"
  )
  // want gives the reported text and its sort.
  for _, row := range []struct {
    source string
    want   [][2]string
  }{
    {"declare const a: any, u: unknown, l: Iterable<number> & number[], b: Uint8Array; [...[1]]; [...a]; [...(u as any)]; [...l]; [...b]; [...new Set('a')];", nil},
    {"declare const a: any, o: { a: 1 } | any, p: PromiseLike<number>; interface I {} declare const i: I; ({ ...{ a: 1 } }); ({ ...a }); ({ ...o }); ({ ...p }); ({ ...i }); ({ ...i, a: 1 });", nil},
    {"function f() {} f.a = 1; const g = () => {}; g.a = 1; ({ ...f }); ({ ...g });", nil},
    {"declare let a: string, b: string[], c: Map<1, 1>, d: { e: 1 }; [...a] = b; ({ ...c } = d); const [...e] = b, { ...h } = d; new Set(...a); ({ ...'a' });", nil},

    {"[...'a'];", [][2]string{{"...'a'", text}}},
    {"const c = 'a'; [...c, ...`${c}`];", [][2]string{{"...c", text}, {"...`${c}`", text}}},
    {"function f<T extends string>(c: T) { [...c]; }", [][2]string{{"...c", text}}},
    {"declare const c: string | number[], d: string & { e: 1 }, e: number | (boolean | (string & { f: 1 })); [...c, ...d, ...(e as any), ...(e as typeof e)];",
      [][2]string{{"...c", text}, {"...d", text}, {"...(e as typeof e)", text}}},
    {"declare function f(...c: string[]): void; declare const c: string; f(...c, 'a', ...c);", [][2]string{{"...c", text}, {"...c", text}}},

    {"({ ...[1] });", [][2]string{{"...[1]", list}}},
    {"declare const c: readonly number[], d: number[] | string[], e: [1] & { f: 1 }; ({ ...c }); ({ ...d }); ({ ...e });", [][2]string{{"...c", list}, {"...d", list}, {"...e", list}}},

    {"declare const c: Set<1> | { a: 1 }, d: Iterable<1>, e: { [Symbol.iterator](): Iterator<1> }; ({ ...c }); ({ ...d }); ({ ...e });",
      [][2]string{{"...c", iterable}, {"...d", iterable}, {"...e", iterable}}},
    {"class C { *[Symbol.iterator]() {} } ({ ...new C() });", [][2]string{{"...new C()", iterable}}},

    {"declare const c: Map<string, 1>; ({ ...c }); ({ ...(c) }); ({ a: 1, ...c });", [][2]string{{"...c", mapped}, {"...(c)", mapped}, {"...c", mapped}}},
    {"declare const c: ReadonlyMap<string, 1>, d: Map<string, 1> & Set<1>, e: Map<string, 1> | { a: 1 }; ({ ...c }); ({ ...d }); ({ ...e });",
      [][2]string{{"...c", mapped}, {"...d", mapped}, {"...e", mapped}}},
    {"class C extends WeakMap<object, 1> {} declare const c: C, d: Map<object, 1> | WeakMap<object, 1>; ({ ...c }); ({ ...d });", [][2]string{{"...c", mapped}, {"...d", mapped}}},

    {"declare const c: Promise<1>, d: Promise<1> & { a: 1 }; ({ ...c }); ({ ...(c || {}) }); ({ ...d });",
      [][2]string{{"...c", promise}, {"...(c || {})", promise}, {"...d", promise}}},
    {"function f<P extends Promise<1>>(c: P) { return { ...c }; }", [][2]string{{"...c", promise}}},

    {"function f() {} function* g() {} const h = () => {}; ({ ...f }); ({ ...g }); ({ ...h });", [][2]string{{"...f", function}, {"...g", function}, {"...h", function}}},
    {"type F = { (): 1; a: 1 } | (() => 1) | object; declare const f: F; ({ ...f });", [][2]string{{"...f", function}}},

    {"class C { a = 1 } class D extends C {} declare const c: C | { b: 1 }, d: C & { b: 1 }; ({ ...new D() }); ({ ...c }); ({ ...d });",
      [][2]string{{"...new D()", instance}, {"...c", instance}, {"...d", instance}}},
    {"function f<T extends Date>(c: T, d: RegExp, e: WeakSet<object>) { ({ ...c }); ({ ...d }); ({ ...e }); }", [][2]string{{"...c", instance}, {"...d", instance}, {"...e", instance}}},
    {"class C {} const D = class {}; const E = Set<number>; ({ ...C }); ({ ...D }); ({ ...E }); ({ ...class {} });",
      [][2]string{{"...C", itsClass}, {"...D", itsClass}, {"...E", itsClass}, {"...class {}", itsClass}}},

    {"class C {} declare const m: Map<string, 1>, o: { a: 1 }; <div {...o} />; <div {...[1]} />; <div {...C} />; <div {...new Date()} />; <div {...m} />;",
      [][2]string{{"{...[1]}", list}, {"{...C}", itsClass}, {"{...new Date()}", instance}, {"{...m}", mapped}}},
    // The parser had to repair the end of this one.
    {"declare const c: Map<string, 1>; const o = { ...c", [][2]string{{"...c", mapped}}},
  } {
    _, _, findings := runRuleFindingsSnapshotFile(t, rule, "main.tsx", row.source, nil)
    var got [][2]string
    for index, finding := range findings {
      sort := finding.Message
      if index < len(row.want) && strings.Contains(sort, row.want[index][1]) {
        sort = row.want[index][1]
      }
      got = append(got, [2]string{row.source[finding.Pos:finding.End], sort})
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s reports %q, want %q", row.source, got, row.want)
    }
  }
}
