package linthost

import (
  "encoding/json"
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
//  1. Report each spread by the sort of its value, in a list, a call, an object
//     and JSX attributes.
//  2. Apply the suggestions for a promise and for a map.
//  3. Allow types by name and by source, and refuse options of another shape.
//
// @evidence contracts/testing.md#behavioral-verification The production cycle runs the rule over a checked Program with each option, and its messages, reported texts and suggested sources are compared.
// @evidence contracts/testing.md#independent-expectations The test file of typescript-eslint 8.77.0 decides the rows. The types come from TypeScript's own library and from declarations in the row.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows put a harmless value beside one that differs in its type, its place or the allowed name.
// @evidence contracts/testing.md#execution-ownership Every row checks one file of a project that exists in memory, in the lint Go process.
func TestNoMisusedSpreadAgreesWithUpstream(t *testing.T) {
  const rule = "typescript/no-misused-spread"
  // Each sort is a part of its message.
  const (
    text, promise, function, mapped    = "on a string", "await the promise", "call the function", "`Object.fromEntries(map)`"
    list, iterable, instance, itsClass = "a list of indices", "an Iterable", "class instances", "class declarations"
  )
  // want gives the reported text and its sort. suggested is the source after the
  // suggestion, or empty when there is none.
  for _, row := range []struct {
    source    string
    want      [][2]string
    suggested string
  }{
    {"declare const a: any, u: unknown, l: Iterable<number> & number[], b: Uint8Array; [...[1]]; [...a]; [...(u as any)]; [...l]; [...b]; [...new Set('a')];", nil, ""},
    {"declare const a: any, o: { a: 1 } | any, p: PromiseLike<number>; interface I {} declare const i: I; ({ ...{ a: 1 } }); ({ ...a }); ({ ...o }); ({ ...p }); ({ ...i }); ({ ...i, a: 1 });", nil, ""},
    {"function f() {} f.a = 1; const g = () => {}; g.a = 1; ({ ...f }); ({ ...g });", nil, ""},
    {"declare let a: string, b: string[], c: Map<1, 1>, d: { e: 1 }; [...a] = b; ({ ...c } = d); const [...e] = b, { ...h } = d; new Set(...a); ({ ...'a' });", nil, ""},

    {"[...'a'];", [][2]string{{"...'a'", text}}, ""},
    {"const c = 'a'; [...c, ...`${c}`];", [][2]string{{"...c", text}, {"...`${c}`", text}}, ""},
    {"function f<T extends string>(c: T) { [...c]; }", [][2]string{{"...c", text}}, ""},
    {"declare const c: string | number[], d: string & { e: 1 }, e: number | (boolean | (string & { f: 1 })); [...c, ...d, ...(e as any), ...(e as typeof e)];",
      [][2]string{{"...c", text}, {"...d", text}, {"...(e as typeof e)", text}}, ""},
    {"declare function f(...c: string[]): void; declare const c: string; f(...c, 'a', ...c);", [][2]string{{"...c", text}, {"...c", text}}, ""},

    {"({ ...[1] });", [][2]string{{"...[1]", list}}, ""},
    {"declare const c: readonly number[], d: number[] | string[], e: [1] & { f: 1 }; ({ ...c }); ({ ...d }); ({ ...e });", [][2]string{{"...c", list}, {"...d", list}, {"...e", list}}, ""},

    {"declare const c: Set<1> | { a: 1 }, d: Iterable<1>, e: { [Symbol.iterator](): Iterator<1> }; ({ ...c }); ({ ...d }); ({ ...e });",
      [][2]string{{"...c", iterable}, {"...d", iterable}, {"...e", iterable}}, ""},
    {"class C { *[Symbol.iterator]() {} } ({ ...new C() });", [][2]string{{"...new C()", iterable}}, ""},

    {"declare const c: Map<string, 1>; const o = { ...c };", [][2]string{{"...c", mapped}}, "declare const c: Map<string, 1>; const o = Object.fromEntries(c);"},
    {"declare const c: Map<string, 1>; const o = { ...(c) };", [][2]string{{"...(c)", mapped}}, "declare const c: Map<string, 1>; const o = Object.fromEntries(c);"},
    {"declare const c: Map<string, 1>; const o = { ...(c, c) };", [][2]string{{"...(c, c)", mapped}}, "declare const c: Map<string, 1>; const o = Object.fromEntries((c, c));"},
    {"declare const c: Map<string, 1>; const o = { /* d */ ...c };", [][2]string{{"...c", mapped}}, "declare const c: Map<string, 1>; const o = { /* d */ ...Object.fromEntries(c) };"},
    {"declare const c: ReadonlyMap<string, 1>; const o = { a: 1, ...c };", [][2]string{{"...c", mapped}}, "declare const c: ReadonlyMap<string, 1>; const o = { a: 1, ...Object.fromEntries(c) };"},
    {"declare const c: Map<string, 1> & Set<1>; const o = { ...c };", [][2]string{{"...c", mapped}}, "declare const c: Map<string, 1> & Set<1>; const o = Object.fromEntries(c);"},
    {"declare const c: Map<string, 1> | { a: 1 }; const o = { ...c };", [][2]string{{"...c", mapped}}, ""},
    {"class C extends WeakMap<object, 1> {} declare const c: C, d: Map<object, 1> | WeakMap<object, 1>; ({ ...c }); ({ ...d });", [][2]string{{"...c", mapped}, {"...d", mapped}}, ""},

    {"declare const c: Promise<1>; const o = { ...c };", [][2]string{{"...c", promise}}, "declare const c: Promise<1>; const o = { ...await c };"},
    {"declare const c: Promise<1>; const o = { ...(c || {}) };", [][2]string{{"...(c || {})", promise}}, "declare const c: Promise<1>; const o = { ...(await (c || {})) };"},
    {"function f<P extends Promise<1>>(c: P) { return { ...c }; }", [][2]string{{"...c", promise}}, "function f<P extends Promise<1>>(c: P) { return { ...await c }; }"},
    {"declare const c: Promise<1> & { a: 1 }; const o = { ...c };", [][2]string{{"...c", promise}}, "declare const c: Promise<1> & { a: 1 }; const o = { ...await c };"},

    {"function f() {} function* g() {} const h = () => {}; ({ ...f }); ({ ...g }); ({ ...h });", [][2]string{{"...f", function}, {"...g", function}, {"...h", function}}, ""},
    {"type F = { (): 1; a: 1 } | (() => 1) | object; declare const f: F; ({ ...f });", [][2]string{{"...f", function}}, ""},

    {"class C { a = 1 } class D extends C {} declare const c: C | { b: 1 }, d: C & { b: 1 }; ({ ...new D() }); ({ ...c }); ({ ...d });",
      [][2]string{{"...new D()", instance}, {"...c", instance}, {"...d", instance}}, ""},
    {"function f<T extends Date>(c: T, d: RegExp, e: WeakSet<object>) { ({ ...c }); ({ ...d }); ({ ...e }); }", [][2]string{{"...c", instance}, {"...d", instance}, {"...e", instance}}, ""},
    {"class C {} const D = class {}; const E = Set<number>; ({ ...C }); ({ ...D }); ({ ...E }); ({ ...class {} });",
      [][2]string{{"...C", itsClass}, {"...D", itsClass}, {"...E", itsClass}, {"...class {}", itsClass}}, ""},

    {"class C {} declare const m: Map<string, 1>, o: { a: 1 }; <div {...o} />; <div {...[1]} />; <div {...C} />; <div {...new Date()} />; <div {...m} />;",
      [][2]string{{"{...[1]}", list}, {"{...C}", itsClass}, {"{...new Date()}", instance}, {"{...m}", mapped}},
      "class C {} declare const m: Map<string, 1>, o: { a: 1 }; <div {...o} />; <div {...[1]} />; <div {...C} />; <div {...new Date()} />; <div {...Object.fromEntries(m)} />;"},
    // The parser had to repair the end of this one.
    {"declare const c: Map<string, 1>; const o = { ...c", [][2]string{{"...c", mapped}}, ""},
  } {
    _, _, findings := runRuleFindingsSnapshotFile(t, rule, "main.tsx", row.source, nil)
    var got [][2]string
    suggested := ""
    for index, finding := range findings {
      sort := finding.Message
      if index < len(row.want) && strings.Contains(sort, row.want[index][1]) {
        sort = row.want[index][1]
      }
      got = append(got, [2]string{row.source[finding.Pos:finding.End], sort})
      for _, suggestion := range finding.Suggestions {
        suggested, _ = applyFindingFixesToText(row.source, []*Finding{{Fix: suggestion.Edits}})
      }
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s reports %q, want %q", row.source, got, row.want)
    }
    if suggested != row.suggested {
      t.Errorf("%s suggests %q, want %q", row.source, suggested, row.suggested)
    }
  }

  const values = "declare const s: string; type B = string & { b: 1 }; declare const b: B; class A { a = 1 } type I = { [Symbol.iterator](): Iterator<1> }; declare const i: I, j: Iterable<1>; function f() {} "
  const spreads = "[...s]; [...b]; ({ ...new A() }); ({ ...i }); ({ ...j }); ({ ...f });"
  for options, allowed := range map[string][]string{
    `{"allow":[]}`:         nil,
    `{"allow":["string"]}`: {"...s", "...b"},
    `{"allow":[{"from":"lib","name":"string"}]}`:                  {"...s", "...b"},
    `{"allow":[{"from":"file","name":"string"}]}`:                 nil,
    `{"allow":[{"from":"file","name":"B"}]}`:                      {"...b"},
    `{"allow":[{"from":"lib","name":"B"}]}`:                       nil,
    `{"allow":["A","I"]}`:                                         {"...new A()", "...i"},
    `{"allow":[{"from":"lib","name":"Iterable"}]}`:                {"...j"},
    `{"allow":["f",{"from":"package","name":"A","package":"a"}]}`: {"...f"},
  } {
    source := values + spreads
    _, _, findings := runRuleFindingsSnapshot(t, rule, source, json.RawMessage(options))
    left := []string{"...s", "...b", "...new A()", "...i", "...j", "...f"}
    left = slices.DeleteFunc(left, func(spread string) bool { return slices.Contains(allowed, spread) })
    var got []string
    for _, finding := range findings {
      got = append(got, source[finding.Pos:finding.End])
    }
    if !slices.Equal(got, left) {
      t.Errorf("%s reports %q, want %q", options, got, left)
    }
  }
  for _, options := range []string{`["string"]`, `{"allow":"string"}`, `{"allow":null}`, `{"allow":[null]}`, `{"allow":[{"name":"A"}]}`, `{"allowed":[]}`} {
    if _, err := newRuleSnapshotEngine(rule, json.RawMessage(options)); err == nil {
      t.Errorf("the options %s must be refused", options)
    }
  }
}
