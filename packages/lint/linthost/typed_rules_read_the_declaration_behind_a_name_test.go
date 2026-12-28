package linthost

import (
  "encoding/json"
  "fmt"
  "path"
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTypedRulesReadTheDeclarationBehindAName verifies each type-aware rule
// reports the shape it exists for and nothing on the shape beside it.
//
// The checker answers what a name declares, and a rule that stops at the name
// itself misses an import, an overload or a destructured property. Every row is
// a file of one Program, so the whole table costs one load of the libraries.
//
//  1. Build one Program from the texts of all rows and of two shared modules.
//  2. Run each rule on the file of its row alone, with the checker of the Program.
//  3. Compare the reported lines, and the texts and messages where a row names them.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on a file of a real Program and returns its findings.
// @evidence contracts/testing.md#independent-expectations The authored types decide every row; no expectation is read from the rule.
// @evidence contracts/testing.md#distinguishing-cases Each reported shape stands beside a silent one that differs in one type, one tag or one position.
// @evidence contracts/testing.md#execution-ownership One Program over texts in memory serves all rows; no command, compiler process or project folder takes part.
func TestTypedRulesReadTheDeclarationBehindAName(t *testing.T) {
  runBesideOthers(t)

  const greeter = "class G { n = 1; greet() { return this.n; } free(this: void) {} static make() {} }\ndeclare const g: G; declare const xs: number[];\n"
  const promise = "declare function p(): Promise<number>;\n"
  const query = "import { useQuery as use } from '@tanstack/react-query'; declare const flag: boolean, unknown: any; declare function load(): Promise<void>;\n"
  rows := []struct {
    rule, source string
    lines        []int
    texts        []string
    message      string
    tsx          bool
  }{
    // `delete target[key]` leaves a hole in an array and removes the entry of a
    // keyed object. The key says nothing about which one it is.
    {rule: "no-array-delete", source: "declare const arr: number[]; declare const pair: [number, number]; declare function next(): number;\ndelete arr[0];\ndelete arr[next()];\ndelete pair[1];\ndelete (arr[0]);", lines: []int{2, 3, 4, 5}, message: "Using delete with an array expression is unsafe."},
    {rule: "no-array-delete", source: "declare const rec: Record<string, number>; declare const map: { [k: string]: number }; declare const k: string;\ndelete rec[k]; delete map[k]; delete (map[k]);"},

    {rule: "no-base-to-string", source: "declare const obj: { id: number };\nconst out = String(obj);", lines: []int{2}},
    {rule: "no-base-to-string", source: "declare const value: string;\nconst out = String(value);"},
    {rule: "no-base-to-string", source: "declare const o: { id: 1 }; declare class V { valueOf(): number; } declare const v: V; let t = '';\nt += o;\n`${v}`;\nfunction f<T extends { id: 1 }>(a: T) { return `${a}`; }\nglobalThis.String(o);", lines: []int{2, 3, 4, 5}, texts: []string{"o", "v", "a", "o"}},
    {rule: "no-base-to-string", source: "class E extends Error {} interface R extends RegExp {} class P { [Symbol.toPrimitive]() { return ''; } } class V { valueOf() { return 1; } }\ndeclare const e: E, r: R, x: RegExp, p: P, v: V, u: URL; declare function tag(...a: unknown[]): void; declare function nothing(): void;\nfunction f<T, U extends string>(t: T, w: U) { return `${t}${w}`; }\n`${e}${r}${x}${p}`; '' + v; '' + u; tag`${{}}`; String(nothing());\n{ const String = (a: unknown) => a; String({}); }"},
    // A branded string and a type parameter over strings convert the other operand.
    {rule: "no-base-to-string", source: "declare const id: string & { brand: 1 }, o: { id: 1 };\nid + o;\no + id;\nfunction f<T extends string>(t: T) { return t + o; }", lines: []int{2, 3, 4}, texts: []string{"o", "o", "o"}},

    {rule: "no-deprecated", source: "/** @deprecated Use newFn instead. */\ndeclare function oldFn(): number;\nconst a = oldFn();", lines: []int{3}, texts: []string{"oldFn"}, message: "`oldFn` is deprecated. Use newFn instead."},
    {rule: "no-deprecated", source: "declare function newFn(): number;\nconst a = newFn();"},
    {rule: "no-deprecated", source: "import { oldFn } from './lib';\nconst a = oldFn();", lines: []int{2}, texts: []string{"oldFn"}, message: "`oldFn` is deprecated. Use newFn instead."},
    {rule: "no-deprecated", source: "import * as lib from './lib';\nlib.oldFn(); lib.newFn();", lines: []int{2}, texts: []string{"oldFn"}},
    {rule: "no-deprecated", source: "import { movedFn, passedFn } from './again';\nmovedFn();\npassedFn();", lines: []int{2, 3}, texts: []string{"movedFn", "passedFn"}},
    {rule: "no-deprecated", source: "import { newFn, oldFn as o } from './lib';\nnewFn();\nexport { o };"},
    {rule: "no-deprecated", source: "import { box } from './lib';\nconst { oldField, freshField } = box;\nconst { oldField: renamed } = box;\nbox.oldField + box.freshField;", lines: []int{2, 3, 4}, texts: []string{"oldField", "oldField", "oldField"}},
    {rule: "no-deprecated", source: "/** @deprecated */\nconst old = 1;\nconst o = { old };", lines: []int{3}, texts: []string{"old"}, message: "`old` is deprecated."},
    {rule: "no-deprecated", source: "function f(a: string): void;\n/** @deprecated Pass a string. */\nfunction f(a: number): void;\nfunction f(a: unknown): void {}\nf('a');\nf(1);", lines: []int{6}, texts: []string{"f"}, message: "`f` is deprecated. Pass a string."},
    {rule: "no-deprecated", source: "class C {\n  /** @deprecated */\n  constructor(a: number);\n  constructor(a: string);\n  constructor(a: unknown) {}\n}\nnew C(1);\nnew C('a');", lines: []int{7}, texts: []string{"C"}},
    {rule: "no-deprecated", source: "/** @deprecated */\nclass Old { size = 1; grow() { return this.size; } }\ndeclare const o: { inner: Old };\no.inner.size;", lines: []int{3}, texts: []string{"Old"}},
    {rule: "no-deprecated", source: "/** @deprecated */\nfunction old(p: number) { const q = p; return q; }"},
    {rule: "no-deprecated", source: "/** @deprecated */\nconst { a, b: [c] } = { a: 1, b: [2] };\na;\nc;", lines: []int{3, 4}, texts: []string{"a", "c"}},
    {rule: "no-deprecated", source: "/** @deprecated Use {@link next} instead. */\nfunction old() {}\nfunction next() {}\nold();", lines: []int{4}, message: "`old` is deprecated. Use next instead."},
    {rule: "no-deprecated", source: "/** @deprecated */\nfunction Old(p: {}) { return null; }\nconst x = <Old></Old>;\nconst y = <Old />;", lines: []int{3, 4}, texts: []string{"Old", "Old"}, tsx: true},
    {rule: "no-deprecated", source: "declare namespace a {\n  /** @deprecated */\n  function Old(p: {}): null;\n}\nconst x = <a.Old></a.Old>;", lines: []int{5}, texts: []string{"Old"}, tsx: true},
    {rule: "no-deprecated", source: "class C {\n  m(a: string): void;\n  /** @deprecated */\n  m(a: number): void;\n  m(a: unknown) {}\n}\ndeclare const c: C;\nc.m('a'); (c.m)('a'); c.m!('a');\nc.m(1);\n(c.m)(1);\nc.m!(1);", lines: []int{9, 10, 11}, texts: []string{"m", "m", "m"}},
    {rule: "no-deprecated", source: "declare function t(a: TemplateStringsArray): void;\n/** @deprecated */\ndeclare function t(a: TemplateStringsArray, b: number): void;\nt`a`;\nt`${1}`;", lines: []int{5}, texts: []string{"t"}},
    {rule: "no-deprecated", source: "/** @deprecated */\ndeclare const f: () => void;\nf();", lines: []int{3}, texts: []string{"f"}},
    {rule: "no-deprecated", source: "/**\n * @deprecated Use {@link next the next}\n * instead.\n */\nfunction old() {}\nfunction next() {}\nold();", lines: []int{7}, message: "`old` is deprecated. Use next the next instead."},
    {rule: "no-deprecated", source: "/** @deprecated See {@link https://a.b/c}. */\nfunction old() {}\nold();", lines: []int{3}, message: "`old` is deprecated. See https://a.b/c."},
    {rule: "no-deprecated", source: "import old, { lib } from './star';\nold();\nlib.newFn();\nlib.oldFn();", lines: []int{2, 4}, texts: []string{"old", "oldFn"}},
    {rule: "no-deprecated", source: "import { ring } from './ring-a';\nring;"},
    // A private name, a literal key in brackets and `super()` are uses as well.
    {rule: "no-deprecated", source: "class C {\n  /** @deprecated */\n  #old = 1;\n  #fresh = 1;\n  sum() { return this.#fresh + this.#old; }\n}", lines: []int{5}, texts: []string{"#old"}, message: "`#old` is deprecated."},
    {rule: "no-deprecated", source: "import { box } from './lib';\ndeclare const maybe: typeof box | undefined, key: 'freshField';\nbox['oldField'] + box['freshField'];\nmaybe?.['oldField'];\nbox[key];", lines: []int{3, 4}, texts: []string{"'oldField'", "'oldField'"}, message: "`oldField` is deprecated."},
    {rule: "no-deprecated", source: "class A {\n  /** @deprecated Pass a number. */\n  constructor(a: string);\n  constructor(a: number);\n  constructor(a: unknown) {}\n}\nclass B extends A { constructor() { super('a'); } }\nclass C extends A { constructor() { super(1); } }", lines: []int{7}, texts: []string{"super"}, message: "`super` is deprecated. Pass a number."},
    // The keys of a literal name the properties of the type that takes it, in
    // any part of that type. Without such a type they declare their own.
    {rule: "no-deprecated", source: "interface Options {\n  /** @deprecated Use fresh. */\n  old?: number;\n  fresh?: number;\n}\ndeclare function open(options: Options | undefined): void;\nopen({ old: 1, fresh: 2 });\nconst a: Options & { more: 1 } = { 'old': 1, more: 1 };\nconst b = { old: 1 };\nconst old = 1;\nopen({ old });\nopen({ ['old']: 1 });", lines: []int{7, 8, 11, 12}, texts: []string{"old", "'old'", "old", "['old']"}, message: "`old` is deprecated. Use fresh."},
    // An assignment pattern reads what it takes apart, at every depth.
    {rule: "no-deprecated", source: "import { box } from './lib';\nlet a: number, oldField: number, freshField: number;\n({ oldField: a, freshField } = box);\n({ oldField } = box);\n({ 'oldField': a, freshField: a } = box);\n({ freshField: a = box.freshField } = box);", lines: []int{3, 4, 5}, texts: []string{"oldField", "oldField", "'oldField'"}, message: "`oldField` is deprecated."},
    {rule: "no-deprecated", source: "interface Inner {\n  /** @deprecated */\n  old?: number;\n  fresh?: number;\n}\ndeclare const o: { inner?: Inner; pair: [number, Inner]; list: Inner[] };\nlet a: number | undefined;\n({ inner: { old: a, fresh: a } = {} } = o);\n({ pair: [, { old: a }], list: [{ fresh: a }] } = o);\n[{ old: a }] = o.list;\n[, { fresh: a }] = o.pair;", lines: []int{8, 9, 10}, texts: []string{"old", "old", "old"}, message: "`old` is deprecated."},
    {rule: "no-deprecated", source: "declare function Box(p: {\n  /** @deprecated */\n  old?: number;\n  fresh?: number;\n}): null;\nconst x = <Box old={1} fresh={2} />;\nconst y = <Box fresh={2}></Box>;", lines: []int{6}, texts: []string{"old"}, tsx: true},
    // A name alone picks no overload, so all of them have to be deprecated.
    {rule: "no-deprecated", source: "declare function f(a: string): void;\n/** @deprecated */\ndeclare function f(a: number): void;\nconst g = f;"},
    {rule: "no-deprecated", source: "/** @deprecated */\ndeclare function f(a: string): void;\n/** @deprecated */\ndeclare function f(a: number): void;\nconst g = f;", lines: []int{5}, texts: []string{"f"}},
    {rule: "no-deprecated", source: "declare function Old(p: { a: string }): null;\n/** @deprecated */\ndeclare function Old(p: { a: number }): null;\nconst x = <Old a={1} />;\nconst y = <Old a=\"b\" />;", lines: []int{4}, texts: []string{"Old"}, tsx: true},

    {rule: "no-floating-promises", source: promise + "p();", lines: []int{2}},
    {rule: "no-floating-promises", source: promise + "async function main(): Promise<void> { await p(); }\nvoid main;"},
    {rule: "no-for-in-array", source: "declare const arr: number[];\nfor (const key in arr) { key; }", lines: []int{2}},
    {rule: "no-for-in-array", source: "declare const record: { value: number };\nfor (const key in record) { key; }"},
    {rule: "no-for-in-array", source: "declare const a: string[] | undefined, b: string[] & { c: 1 };\nfor (const k in a) {}\nfor (const k in b) {}\nfunction f<T extends string[]>(c: T) { for (const k in c) {} }", lines: []int{2, 3, 4}},
    // Every list with numeric keys and a `length` yields its keys as strings.
    {rule: "no-for-in-array", source: "declare const a: Uint8Array | null, b: RegExpMatchArray, c: string;\nfor (const k in a) {}\nfor (const k in b) {}\nfor (const k in c) {}\nfunction f() { for (const k in arguments) {} }", lines: []int{2, 3, 4, 5}},
    {rule: "no-for-in-array", source: "declare const a: { [k: number]: 1 }, b: { [k: number]: 1; length: string }, c: { length: number }, d: Map<1, 1>;\nfor (const k in a) {} for (const k in b) {} for (const k in c) {} for (const k in d) {}"},
    {rule: "no-for-in-array", source: "declare const a: string[] | { b: 1 }, c: undefined, d: any;\nfor (const k in a) {} for (const k in c) {} for (const k in d) {}\nfunction f<T>(e: T) { for (const k in e) {} }"},
    {rule: "no-meaningless-void-operator", source: "function fn(): void {}\nvoid fn();", lines: []int{2}},
    {rule: "no-meaningless-void-operator", source: "function fn(): number { return 1; }\nvoid fn();"},
    {rule: "no-unnecessary-boolean-literal-compare", source: "declare const flag: boolean;\nconst yes = flag === true;", lines: []int{2}},
    {rule: "no-unnecessary-boolean-literal-compare", source: "declare const flag: boolean;\nif (flag) { flag; }"},
    {rule: "no-unnecessary-condition", source: "declare const obj: { value: number };\nif (obj) { obj; }", lines: []int{2}},
    {rule: "no-unnecessary-condition", source: "declare const flag: boolean;\nif (flag) { flag; }"},
    // The value of an enum member decides, not the name its type prints.
    {rule: "no-unnecessary-condition", source: "enum E { Z, A } enum S { N = '', B = 'b' }\ndeclare const z: E.Z, n: S.N;\nif (z) {}\nif (n) {}", lines: []int{3, 4}, texts: []string{"z", "n"}, message: "Unnecessary conditional, value is always falsy."},
    {rule: "no-unnecessary-condition", source: "enum E { Z, A } enum S { N = '', B = 'b' }\ndeclare const a: E.A, b: S.B, e: E;\nif (a) {}\nif (b) {}\nif (e) {}", lines: []int{3, 4}, texts: []string{"a", "b"}, message: "Unnecessary conditional, value is always truthy."},
    // An index signature and an array promise a value they may not hold.
    {rule: "no-unnecessary-condition", source: "declare const arr: object[], rec: Record<string, object>, k: string, box: { a: object } | undefined;\nif (arr[0]) {} if ((rec[k])) {} if (rec.foo) {} if (arr[0]?.valueOf) {} if (arr[0]?.valueOf()) {} if (box?.a) {}"},
    {rule: "no-unnecessary-condition", source: "declare const arr: object[], pair: [object], rec: Record<'a', object>;\nif (pair[0]) {}\nif (rec.a) {}\nif (arr.slice) {}\nif (arr[0].valueOf) {}", lines: []int{2, 3, 4, 5}},
    // Each operand of a compound condition is judged once.
    {rule: "no-unnecessary-condition", source: "declare const o: object, f: boolean;\nif (o && f) {}\nif (f && o) {}\nif (!o) {}\nif (!(o || f)) {}\nconst x = f && o;", lines: []int{2, 3, 4, 5}, texts: []string{"o", "o", "o", "o"}},
    {rule: "no-unnecessary-condition", source: "declare const a: {}, b: symbol, c: Object, d: String;\nif (a) {} if (c) {} if (d) {} while (true) { break; } if (!false) {}\nif (b) {}\nif ({}) {}", lines: []int{3, 4}},
    {rule: "no-unnecessary-template-expression", source: "declare const label: string;\nconst s = `${label}`;", lines: []int{2}},
    {rule: "no-unnecessary-template-expression", source: "declare const id: string & { brand: 1 };\nconst s = `${id}`;", lines: []int{2}},
    {rule: "no-unnecessary-template-expression", source: "const a = `x\\`y`;\nconst b = `x\ny`;"},
    {rule: "no-unnecessary-template-expression", source: "declare const label: string;\nconst s = label;"},
    // A literal can stand in the text of the template itself.
    {rule: "no-unnecessary-template-expression", source: "declare const n: number;\n`a${'b'}`;\n`${1}${(true)} ${null}`;\n`${n}${undefined}, ${Infinity}`;\n`a${`b${n}`}`;\n`a${`b`}`;\n`a${'  '}b`;", lines: []int{2, 3, 3, 3, 4, 4, 5, 6, 7}, texts: []string{"${'b'}", "${1}", "${(true)}", "${null}", "${undefined}", "${Infinity}", "${`b${n}`}", "${`b`}", "${'  '}"}},
    // A comment has no place in the text, and an editor strips blanks at the end of a line.
    {rule: "no-unnecessary-template-expression", source: "declare const n: number, label: string;\n`a${n}`; `a${-1}`; `a${label}`; `${/* a */ 'b'}`; `${label /* a */}`; `a${'  '}\n`; `a${`  `}\n`; `a${''}\n`;\nfunction f(undefined: string) { return `a${undefined}`; }"},
    {rule: "no-unnecessary-template-expression", source: "type A = 'a' | 'b';\ntype B = `${A}`;\ntype C = `a${'b'}${1}`;\ntype D = `${A}${null}${undefined}${`c`}`;", lines: []int{2, 3, 3, 4, 4, 4}, texts: []string{"`${A}`", "${'b'}", "${1}", "${null}", "${undefined}", "${`c`}"}},
    {rule: "no-unnecessary-template-expression", source: "enum E { A = 'a' }\ntype B = `${E}`; type C<T extends string> = `${T}`; type D = `a${string}`; type F = `${number}`; type G = `a${-1}`; type H = `a${/* b */ 'c'}`;"},
    // A tag reads the text of its own template and the value of what is in it.
    {rule: "no-unnecessary-template-expression", source: "declare const label: string; declare function tag(...a: unknown[]): any;\ntag`a`; tag`${label}`;\ntag`${`${label}`}`;\ntag`${`a`}`;\ntag(`b`)`c`;", lines: []int{3, 4, 5}, texts: []string{"`${label}`", "`a`", "`b`"}},

    {rule: "no-unnecessary-type-arguments", source: "declare function f<T = string>(value: T): T;\nconst out = f<string>('hello');", lines: []int{2}, texts: []string{"string"}},
    {rule: "no-unnecessary-type-arguments", source: "declare function f<T = string>(value: T): T;\nconst out = f<number>(1);"},
    {rule: "no-unnecessary-type-arguments", source: "declare function f<T = string>(): T;\nf<any>();"},
    {rule: "no-unnecessary-type-arguments", source: "declare function f<T = {}>(): T;\nf<{ a?: string }>();\nf<{}>();", lines: []int{3}, texts: []string{"{}"}},
    {rule: "no-unnecessary-type-arguments", source: "declare function t<T = string>(a: TemplateStringsArray): T;\nt<string>`a`;\nt<number>`a`;", lines: []int{2}, texts: []string{"string"}},
    {rule: "no-unnecessary-type-arguments", source: "declare function Box<T = string>(p: { v?: T }): null;\nconst x = <Box<string> v=\"a\" />;\nconst y = <Box<string>></Box>;\nconst z = <Box<number> v={1} />;", lines: []int{2, 3}, texts: []string{"string", "string"}, tsx: true},
    // A class without a constructor has the parameters of its base, but type
    // parameters of its own.
    {rule: "no-unnecessary-type-arguments", source: "declare const Base: { new <A = number>(): { a: A } };\nclass Own<T = string> extends Base<number> { value?: T; }\nnew Own<number>();\nnew Own<string>();", lines: []int{4}, texts: []string{"string"}},
    {rule: "no-unnecessary-type-arguments", source: "class Registry<T = string> extends Set<T> {}\nnew Registry<any>();\nnew Registry<string>();\nclass Plain<T = string> { value?: T; }\nnew Plain<string>();\nclass Built<T = string> { constructor(value?: T) {} }\nnew Built<string>('a');", lines: []int{3, 5, 7}, texts: []string{"string", "string", "string"}},
    {rule: "no-unnecessary-type-arguments", source: "declare class Component<P> { constructor(props: P); }\nclass List<T = string> extends Component<{ v?: T }> {}\nconst x = <List<string> v=\"a\" />;\nconst y = <List<number> v={1} />;", lines: []int{3}, texts: []string{"string"}, tsx: true},
    // One of the merged declarations writes the default for all of them.
    {rule: "no-unnecessary-type-arguments", source: "interface Merged<T> { a?: T }\nclass Merged<T = string> { b?: T }\nnew Merged<string>();\nnew Merged<number>();\ndeclare const merged: Merged<string>;", lines: []int{3, 5}, texts: []string{"string", "string"}},
    {rule: "no-unnecessary-type-arguments", source: "type Name = string;\ndeclare function f<T = string>(): T;\nf<Name>();", lines: []int{3}, texts: []string{"Name"}},

    {rule: "no-unnecessary-type-assertion", source: "declare const text: string;\nconst value = text as string;", lines: []int{2}},
    {rule: "no-unnecessary-type-assertion", source: "declare const input: unknown;\nconst value = input as string;"},
    {rule: "no-unnecessary-type-assertion", source: "class Box<T> { value?: T; }\nclass Plain { value?: string; }\nnew Box() as Box<string>;\nnew Box<string>() as Box<string>;\nnew Plain() as Plain;", lines: []int{4, 5}},
    // Type arguments given before the call leave nothing to infer, while a
    // composed function has a type parameter that no source declares.
    {rule: "no-unnecessary-type-assertion", source: "class Names extends Set<string> {}\ndeclare function make<T>(): T[];\nconst names = make<string>;\nnew Names() as Names;\nnames() as string[];\nmake() as string[];", lines: []int{4, 5}},
    {rule: "no-unnecessary-type-assertion", source: "declare function id<T>(x: T): T;\ndeclare function pair<A, B, C, D>(f: (a: A) => B, g: (c: C) => D): (a: A, c: C) => [B, D];\nconst both = pair(id, id);\nboth('a', 1) as ['a', 1];"},
    {rule: "no-unnecessary-type-assertion", source: "declare const a: any, s: string, o: {}, u: unknown;\ns as any; a as string; o as { a?: 1 }; a!; u!;\nfunction f<T, U extends string | undefined>(t: T, v: U) { t!; v!; }\nlet m = 'on' as 'on'; declare function get<T>(): T;\nget() as string; ({ a: 'x' }) as { a: 'x' }; [1] as number[]; (() => 1) as () => number;\nlet later: string; if (s) { later = s; } later!;"},
    {rule: "no-unnecessary-type-assertion", source: "enum E { A, B } declare const a: any, b: boolean, s: string, e: E;\na as any;\nb as boolean;\ne as E;\nconst m = 'on' as 'on';\nclass C { readonly k = 1 as 1; }\nfunction f<T extends string, U>(t: T, w: U & {}) { return [t!, w!]; }\nlet x: string = s; x!;\nlet y: string; function g() { y!; }", lines: []int{2, 3, 4, 5, 6, 7, 7, 8, 9}},
    {rule: "no-unsafe-argument", source: "declare const anyValue: any;\ndeclare function takes(value: number): void;\ntakes(anyValue);", lines: []int{3}},
    {rule: "no-unsafe-argument", source: "declare const value: number;\ndeclare function takes(value: number): void;\ntakes(value);"},
    {rule: "no-unsafe-call", source: "declare const anyValue: any;\nanyValue();", lines: []int{2}},
    {rule: "no-unsafe-call", source: "declare const callable: () => void;\ncallable();"},
    {rule: "no-unsafe-enum-comparison", source: "enum Color { Red = 'red', Blue = 'blue' }\ndeclare const color: Color;\nconst red = color === 'red';", lines: []int{3}},
    {rule: "no-unsafe-enum-comparison", source: "enum Color { Red = 'red', Blue = 'blue' }\ndeclare const color: Color;\nconst red = color === Color.Red;"},
    {rule: "no-unsafe-member-access", source: "declare const anyValue: any;\nconst prop = anyValue.foo;", lines: []int{2}},
    {rule: "no-unsafe-member-access", source: "declare const value: { foo: number };\nconst prop = value.foo;"},
    {rule: "no-unsafe-return", source: "declare const anyValue: any;\nfunction asNumber(): number {\n  return anyValue;\n}", lines: []int{3}},
    {rule: "no-unsafe-return", source: "declare const value: number;\nfunction asNumber(): number { return value; }"},
    {rule: "no-unsafe-unary-minus", source: "declare const text: string;\nconst a = -text;", lines: []int{2}},
    {rule: "no-unsafe-unary-minus", source: "declare const value: number;\nconst a = -value;"},
    {rule: "non-nullable-type-assertion-style", source: "declare const maybe: string | undefined;\nconst value = maybe as string;", lines: []int{2}},
    {rule: "non-nullable-type-assertion-style", source: "declare const input: unknown;\nconst value = input as string;"},
    {rule: "non-nullable-type-assertion-style", source: "declare const maybe: string | undefined, input: unknown;\nconst value = <string>maybe;\nconst other = <string>input;", lines: []int{2}},
    {rule: "only-throw-error", source: "function bad(): never {\n  throw 'boom';\n}", lines: []int{2}},
    {rule: "only-throw-error", source: "function good(): never { throw new Error('boom'); }"},
    // Only a library `Error`, or a type that inherits from it, is one.
    {rule: "only-throw-error", source: "class Plain { message = ''; } { class Error { own = 1; } const f = () => { throw new Error(); }; }\nconst a = () => { throw { code: 1 }; };\nconst b = () => { throw new Plain(); };\nconst c = () => { class Own extends Error {} throw Own; };\nconst d = () => { throw Symbol(); };\nconst e = (x: Error | undefined) => { throw x; };\nconst f = <T extends { code: 1 }>(x: T) => { throw x; };\nconst g = () => { throw {}; };\nconst h = () => { throw [1] as [1]; };", lines: []int{1, 2, 3, 4, 5, 6, 7, 8, 9}},
    {rule: "only-throw-error", source: "class Own extends TypeError {} class Generic<T> extends Own { value?: T; again() { throw this; } }\ndeclare const Mixed: new () => { extra: 1 } & Error; class Mixin extends Mixed {} declare const Any: any; class Unknown extends Any {}\ndeclare const own: Generic<string> | Mixin | RangeError | Unknown, both: Error & { code: 1 }, any: any;\nconst a = () => { throw own; }, b = () => { throw both; }, c = () => { throw any; }, d = () => { throw new Error('') as Error; };\nfunction e<T, U extends Error>(t: T, u: U, x: unknown) { if (t) throw t; if (typeof x === 'object' && x) throw x; if (x) throw x; throw u; }"},
    // A caught value is passed on, a resolved one is thrown anew.
    {rule: "only-throw-error", source: promise + "try { p(); } catch (e) { if (typeof e === 'string') throw e; }\np().catch((e: string) => { throw e; }); p().then(() => {}, (e: string) => { throw e; });\np().catch(function (this: void, e: string) { throw e; });"},
    {rule: "only-throw-error", source: promise + "p().then((v) => { throw v; });\np().catch((e: string, more: string) => { throw more; });\n[''].map((s) => { throw s; });", lines: []int{2, 3, 4}},
    {rule: "prefer-promise-reject-errors", source: "Promise.reject({ code: 1 });\nnew Promise((_, reject) => { reject(new Date()); });", lines: []int{1, 2}},
    // Without an argument the reason is `undefined`.
    {rule: "prefer-promise-reject-errors", source: "Promise.reject();\nnew Promise((_, reject) => { reject(); });", lines: []int{1, 2}, texts: []string{"Promise.reject()", "reject()"}},
    // A spread is judged by what it holds.
    {rule: "prefer-promise-reject-errors", source: "declare const errors: [Error], names: [string], any: [any];\nPromise.reject(...errors); Promise.reject(...any);\nPromise.reject(...names);\nnew Promise((_, reject) => { reject(...errors); });\nnew Promise((_, reject) => { reject(...names); });", lines: []int{3, 5}, texts: []string{"Promise.reject(...names)", "reject(...names)"}},
    {rule: "prefer-find", source: "declare const arr: string[];\nconst first = arr.filter((s) => s.length > 0)[0];", lines: []int{2}},
    {rule: "prefer-find", source: "declare const arr: string[];\nconst first = arr.find((s) => s.length > 0);"},
    {rule: "prefer-includes", source: "declare const arr: string[];\nconst found = arr.indexOf('a') !== -1;", lines: []int{2}},
    {rule: "prefer-includes", source: "declare const arr: string[];\nconst found = arr.includes('a');"},
    {rule: "prefer-promise-reject-errors", source: "function bad(): Promise<never> {\n  return Promise.reject('boom');\n}", lines: []int{2}},
    {rule: "prefer-promise-reject-errors", source: "function good(): Promise<never> { return Promise.reject(new Error('boom')); }"},
    {rule: "prefer-reduce-type-parameter", source: "declare const list: number[];\nconst all = list.reduce(\n  (acc, value) => { acc.push(String(value)); return acc; },\n  [] as string[],\n);", lines: []int{4}},
    {rule: "prefer-reduce-type-parameter", source: "declare const list: number[];\nconst all = list.reduce<string[]>((acc, value) => { acc.push(String(value)); return acc; }, []);"},
    {rule: "prefer-regexp-exec", source: "declare const text: string;\nconst m = text.match(/foo/);", lines: []int{2}},
    {rule: "prefer-regexp-exec", source: "declare const text: string;\nconst m = /foo/.exec(text);"},
    {rule: "prefer-return-this-type", source: "class Chain {\n  set(name: string): Chain {\n    return this;\n  }\n}", lines: []int{2}},
    {rule: "prefer-return-this-type", source: "class Chain { set(name: string): this { return this; } }"},
    {rule: "prefer-string-starts-ends-with", source: "declare const text: string;\ndeclare const needle: string;\nconst starts = text.indexOf(needle) === 0;", lines: []int{3}},
    {rule: "prefer-string-starts-ends-with", source: "declare const text: string;\ndeclare const needle: string;\nconst starts = text.startsWith(needle);"},
    {rule: "promise-function-async", source: promise + "function make(): Promise<number> {\n  return p();\n}", lines: []int{2}},
    {rule: "promise-function-async", source: promise + "async function make(): Promise<number> { return p(); }"},
    {rule: "related-getter-setter-pairs", source: "class Mismatch {\n  private _value = 'abc';\n  get value(): string {\n    return this._value;\n  }\n  set value(next: number) {\n    this._value = String(next);\n  }\n}", lines: []int{3}},
    {rule: "related-getter-setter-pairs", source: "class Match { private _value = 'abc'; get value(): string { return this._value; } set value(next: string) { this._value = next; } }"},
    // A setter may take more than the getter gives, but not less.
    {rule: "related-getter-setter-pairs", source: "class C { get at(): Date { return new Date(); } set at(v: Date | string) {} }"},
    {rule: "related-getter-setter-pairs", source: "class C {\n  get at(): Date | string { return ''; }\n  set at(v: Date) {}\n}", lines: []int{2}},
    {rule: "related-getter-setter-pairs", source: "interface I {\n  get v(): string;\n  set v(x: number);\n}\ntype T = {\n  get v(): string;\n  set v(x: number);\n};\nclass P {\n  get #v(): string { return ''; }\n  set #v(x: number) {}\n  set v(x: string) {}\n}", lines: []int{2, 6, 10}},
    {rule: "require-array-sort-compare", source: "declare const numbers: number[];\nnumbers.sort();", lines: []int{2}},
    {rule: "require-array-sort-compare", source: "declare const numbers: number[];\nnumbers.sort((a, b) => a - b);"},
    {rule: "require-await", source: "async function pointless(): Promise<number> {\n  return 1;\n}\nconst arrow = async () => 1;", lines: []int{1, 4}, texts: []string{"async", "async"}},
    {rule: "require-await", source: promise + "declare function ag(): AsyncIterable<number>;\nasync function forAwait() { for await (const value of ag()) { value; } }\nasync function returnsPromise() { return p(); }\nasync function forLoop() { for (const _ of [1]) { await p(); } }\nasync function empty() {}\nasync function either(x: boolean) { return x ? p() : 1; }"},
    // A generator has to yield a promise or delegate to an async iterable, and an
    // `any` is not known to be a promise.
    {rule: "require-await", source: promise + "declare const source: AsyncIterable<number>;\nasync function* promises() { yield p(); }\nasync function* delegates() { yield* source; }\nasync function* empty() {}"},
    {rule: "require-await", source: "async function* numbers() { yield 1; }\nasync function* items() { yield* [1]; }\nasync function* nothing() { yield; }\nasync function anything(x: any) { return x; }", lines: []int{1, 2, 3, 4}, texts: []string{"async", "async", "async", "async"}},
    {rule: "require-await", source: "declare function open(): AsyncDisposable;\nasync function awaitUsing() { await using file = open(); file; }\nasync function plainUsing(file: Disposable) { using held = file; held; }", lines: []int{3}},
    // An arrow that returns another one does not await what the inner one awaits.
    {rule: "require-await", source: promise + "const outer = async () =>\n  async () => { await p(); };", lines: []int{2}, texts: []string{"async"}},
    {rule: "restrict-plus-operands", source: "const mixed = 1 + 'a';", lines: []int{1}},
    {rule: "restrict-plus-operands", source: "const sum = 1 + 2;"},
    {rule: "restrict-template-expressions", source: "declare const obj: { id: number };\nconst s = `value=${obj}`;", lines: []int{2}},
    {rule: "restrict-template-expressions", source: "declare const value: string;\nconst s = `value=${value}`;"},
    // These library objects print their content. A type of the project under such a name need not.
    {rule: "restrict-template-expressions", source: "class E extends Error {} interface R extends RegExp {}\ndeclare const e: E | TypeError, r: R, x: RegExp, u: URL, q: URLSearchParams | string; function f<T extends Error>(t: T) { return `${t}`; }\n`${e}${r}${x}${u}${q}`;"},
    {rule: "restrict-template-expressions", source: "declare const e: Error | null, d: Date, m: Map<1, 1>;\n`${e}${d}${m}`;\n{ class URL { a = 1; } const u = new URL(); `${u}`; }", lines: []int{2, 2, 2, 3}, texts: []string{"e", "d", "m", "u"}},

    {rule: "return-await", source: promise + "async function main(): Promise<number> {\n  try {\n    return p();\n  } catch (err) {\n    return 0;\n  }\n}", lines: []int{4}},
    {rule: "return-await", source: promise + "async function main(): Promise<number> { try { return await p(); } catch (err) { return 0; } }"},
    {rule: "return-await", source: promise + "async function main() { try { return 1; } catch { return p(); } finally { p; } }", lines: []int{2}, texts: []string{"return p();"}},
    {rule: "return-await", source: promise + "async function main() { try { return 1; } catch { return p(); } }"},
    // A `finally`, and a `catch` without one, leave the decision to the outer statement.
    {rule: "return-await", source: promise + "async function main() { try { p; } finally { return p(); } }\nasync function nested() { try { p; } finally { try { p; } catch { return p(); } } }\nasync function twice() { try { p; } catch { try { p; } catch { return p(); } } }"},
    {rule: "return-await", source: promise + "async function main() {\n  try {\n    try { p; } finally { return p(); }\n  } catch {}\n}\nasync function nested() {\n  try { p; } catch {\n    try { p; } finally { return p(); }\n  } finally { p; }\n}", lines: []int{4, 9}, texts: []string{"return p();", "return p();"}},
    // A resource of an earlier `using` is disposed when its scope ends.
    {rule: "return-await", source: promise + "declare function open(): Disposable & AsyncDisposable;\nasync function plain() { using file = open(); return p(); }\nasync function awaited(f: boolean) { await using file = open(); if (f) { return p(); } return 1; }\nasync function loop() { for (using file of [open()]) { return p(); } return 1; }\nasync function caught() { try { p; } catch { using file = open(); return p(); } return 1; }", lines: []int{3, 4, 5, 6}},
    {rule: "return-await", source: promise + "declare function open(): Disposable;\nasync function later(f: boolean) { if (f) return p(); using file = open(); return await p(); }\nasync function beside() { { using file = open(); } const kept = open(); return p(); }\nasync function outer() { using file = open(); const inner = async () => { return p(); }; await inner(); }\nasync function value() { using file = open(); return 1; }"},
    // Only an async function can await, and each part of a value has its own type.
    {rule: "return-await", source: promise + "function main() { try { return p(); } catch { return null; } }\nasync function outer() { try { return () => { try { return p(); } catch { return null; } }; } catch { return null; } }"},
    {rule: "return-await", source: promise + "async function main(f: boolean, q?: Promise<number>) {\n  try {\n    if (f) return f ? p() : 1;\n    if (q) return q ?? 1;\n    if (f) return f && p();\n    return p() as Promise<number>;\n  } catch { return 0; }\n}", lines: []int{4, 5, 6, 7}},
    {rule: "return-await", source: promise + "async function main(f: boolean) {\n  try {\n    if (f) return f ? await p() : 1;\n    if (f) return p() && 1;\n    return (await p()) || 1;\n  } catch { return 0; }\n}"},

    {rule: "strict-boolean-expressions", source: "declare const count: number;\nif (count) { count; }", lines: []int{2}},
    {rule: "strict-boolean-expressions", source: "declare const flag: boolean;\nif (flag) { flag; }"},

    {rule: "unbound-method", source: greeter + "const a = g.greet;\nxs.map(g.greet);\nlet v; v = g.greet;\nconst b = g.n || g.greet;\nconst c = (g.greet);\nconst d = g.n ? g.greet : null;\nconst e = { run: g.greet };", lines: []int{3, 4, 5, 6, 7, 8, 9}, texts: []string{"g.greet", "g.greet", "g.greet", "g.greet", "g.greet", "g.greet", "g.greet"}},
    {rule: "unbound-method", source: greeter + "{ const { greet } = g; }\n{ const { greet: h } = g; }\nfunction take({ greet, n }: G) {}", lines: []int{3, 4, 5}, texts: []string{"greet", "greet", "greet"}},
    {rule: "unbound-method", source: greeter + "g.greet(); (g.greet)(); g.greet!(); g.greet.bind(g); g.greet.name;\nif (g.greet) {} if (!g.greet) {} g.greet ? 1 : 2; g.greet && g.greet();\nconst a = typeof g.greet, b = g.greet === null, c = g.greet == null; void g.greet;\ng.greet = () => 1;"},
    {rule: "unbound-method", source: greeter + "const f = g.free; const { free, n } = g; const m = G.make;\nclass H extends G { constructor() { super(); this.greet = super.greet; } }"},
    {rule: "unbound-method", source: greeter + "for (; g.greet;) {} while (g.greet) {} do {} while (g.greet); switch (g.greet) { default: } if (g.n || g.greet) {} if (g.n && g.greet) {}\ng.greet['name']; delete g.greet; g.greet`a`; (g.greet as any)(); (g.greet satisfies unknown)();\ng.greet != null; g.greet !== null; g.greet instanceof Function; 'a' in g.greet; g.greet ?? 1;"},
    {rule: "unbound-method", source: greeter + "const x = g.n && g.greet;\nclass H extends G { other = new G(); constructor() { super(); this.other.greet = super.greet; this.greet = g.greet; } }\nconst { 'greet': h } = g;\nconst y = g.n ?? g.greet;\nconst z = g.greet as unknown;", lines: []int{3, 4, 4, 5, 6, 7}, texts: []string{"g.greet", "super.greet", "g.greet", "'greet'", "g.greet", "g.greet"}},
    // Brackets with a literal key and an assignment pattern take a method away too.
    {rule: "unbound-method", source: greeter + "const a = g['greet'], b = g?.['greet'];\nlet greet: unknown;\n({ greet } = g);\n({ greet: greet, n: greet } = g);", lines: []int{3, 3, 5, 6}, texts: []string{"g['greet']", "g?.['greet']", "greet", "greet"}},
    {rule: "unbound-method", source: greeter + "declare const k: string; g['greet'](); g['free']; g['n']; xs[0]; (g as any)[k];\nclass H extends G { constructor() { super(); this['greet'] = super['greet']; } }"},

    // A type parameter is its constraint, and one part of an intersection is enough.
    {rule: "restrict-plus-operands", source: "declare const id: string & { brand: 1 }, n: number & { unit: 1 };\n'#' + id; 1 + n; let s = ''; s += id; let k = 1; k += n; k -= 1;\nfunction f<T extends string, U, V extends bigint>(t: T, u: U, v: V) { t + 'a'; u + 'a'; v + 1n; }\nfunction g<T>(s: string | T, n: T | number, b: T | bigint) { s + 'a'; n + 1; b + 1n; }"},
    {rule: "restrict-plus-operands", source: "declare const id: string & { brand: 1 };\n1 + id;\nfunction f<T extends string>(t: T) { return t + 1; }\nlet s = ''; s += 1;\nfunction g<T>(s: string | T, n: T | null) { s + 1; n + 'a'; }", lines: []int{2, 3, 4, 5, 5}, texts: []string{"1 + id", "t + 1", "s += 1", "s + 1", "n + 'a'"}},
    {rule: "restrict-template-expressions", source: "declare const id: string & { brand: 1 }; declare function tag(...a: unknown[]): void;\n`${id}`; tag`${{}}`;\nfunction f<T extends string | number, U>(t: T, u: U) { return `${t}${u}`; }"},
    {rule: "restrict-template-expressions", source: "declare const o: { a: 1 } & { b: 1 }; declare function tag(...a: unknown[]): void;\n`${o}`;\nfunction f<T extends object>(t: T) { return `${t}`; }\ntag`${`${o}`}`;", lines: []int{2, 3, 4}, texts: []string{"o", "t", "o"}},
    {rule: "no-unsafe-unary-minus", source: "declare const n: number & { unit: 1 };\n-n;\nfunction f<T extends number, U extends bigint, V>(t: T, u: U, v: V) { -t; -u; -v; }"},
    {rule: "no-unsafe-unary-minus", source: "function f<T extends string>(t: T) { return -t; }", lines: []int{1}},
    {rule: "no-unnecessary-boolean-literal-compare", source: "function f<T extends boolean>(t: T) { return t === true; }", lines: []int{1}},
    {rule: "no-unnecessary-boolean-literal-compare", source: "declare const b: boolean | undefined;\nb === true;"},
    {rule: "prefer-includes", source: "declare const id: string & { brand: 1 };\nid.indexOf('a') !== -1;\nfunction f<T extends string[]>(t: T) { return t.indexOf('a') < 0; }", lines: []int{2, 3}},
    // Another type with a matching pair of methods takes the same advice.
    {rule: "prefer-includes", source: "declare const a: Uint8Array, b: RegExpMatchArray, c: { indexOf(x: 1, y?: 2): number; includes(x: 1, y?: 2): boolean };\na.indexOf(1) !== -1;\nb.indexOf('a') < 0;\nc.indexOf(1) >= 0;\nconst none = -1; b.indexOf('a', 1) === none;", lines: []int{2, 3, 4, 5}},
    {rule: "prefer-includes", source: "declare const a: { indexOf(x: 1, y?: 2): number; includes(x: 1): boolean }, b: { indexOf(x: 1): number; includes: boolean };\na.indexOf(1) !== -1; b.indexOf(1) !== -1;"},
    // A test of one fixed text asks a string for it.
    {rule: "prefer-includes", source: "declare const s: string;\n/ab/.test(s);\n/a\\.b/u.test(s);\nconst p = new RegExp('ab'); p.test(s);", lines: []int{2, 3, 4}, texts: []string{"/ab/.test(s)", "/a\\.b/u.test(s)", "p.test(s)"}},
    {rule: "prefer-includes", source: "declare const s: string, x: any, l: string[], t: { test(s: string): 1 };\n/ab/i.test(s); /ab/g.test(s); /ab/y.test(s); /a[rz]/.test(s); /a|b/.test(s); /^ab/.test(s); /ab/.test(x); /ab/.exec(s); t.test(s);\nfunction f(RegExp: any) { return new RegExp('a').test(s); }"},
    {rule: "prefer-includes", source: "declare const a: { indexOf(x: 1): number }, b: string[] | undefined;\na.indexOf(1) !== -1; b?.indexOf('a') !== -1;\nfunction f<T extends { indexOf(x: 1): number }>(t: T) { return t.indexOf(1) < 0; }"},
    {rule: "prefer-regexp-exec", source: "function f<T extends string>(t: T) { return t.match(/a/); }", lines: []int{1}},
    // The page of the rule states these two readings of the types, which upstream
    // does not have: a list that may be missing is one, and a union of string
    // arrays holds strings.
    {rule: "require-array-sort-compare", source: "declare const xs: number[] | undefined, ss: string[] | ['a'];\nxs?.sort(); ss.sort();\nfunction f<T extends number[]>(t: T) { t['toSorted'](); }", lines: []int{2, 3}},
    // Strings are sorted as strings, which is the default of `ignoreStringArrays`.
    {rule: "require-array-sort-compare", source: "declare const a: string[], b: readonly ('x' | 'y')[], c: [string, 'z'], d: string[] | undefined;\na.sort(); b.toSorted(); c.sort(); d?.sort();\nfunction f<T extends string>(t: T[]) { t.sort(); }"},
    {rule: "require-array-sort-compare", source: "declare const a: (string | number)[], b: [string, number], c: string[] | number[], d: any[];\na.sort();\nb.sort();\nc.sort();\nd.sort();", lines: []int{2, 3, 4, 5}},

    // The advice has to fit: `find` gives no entry to write, a sticky regex
    // starts at index 0, and `reduce<T>` checks what an assertion claims.
    {rule: "prefer-find", source: "declare const xs: string[] | undefined;\nxs?.filter((x) => x)[0];\nfunction f<T extends string[]>(t: T) { return t.filter((x) => x).at(0); }", lines: []int{2, 3}},
    {rule: "prefer-find", source: "declare const xs: string[], ys: { filter(f: unknown): string[] };\nxs.filter((x) => x)[0] = 'a'; delete xs.filter((x) => x)[0]; (xs.filter((x) => x)[0]) = 'a'; [xs.filter((x) => x)[0]] = ['a'];\nys.filter(1)[0];"},
    // Any constant that means the first entry counts, and `at` cuts a fraction off.
    {rule: "prefer-find", source: "declare const xs: string[], f: (x: string) => boolean; const first = 0;\nxs.filter(f)[first];\nxs.filter(f)[-0];\nxs.filter(f)['0'];\nxs.filter(f)[0n as any];\nxs.filter(f).at(0.5);\nxs.filter(f).at(-0);\nxs.filter(f).at(null as any);", lines: []int{2, 3, 4, 5, 6, 7, 8}},
    {rule: "prefer-find", source: "declare const xs: string[], f: (x: string) => boolean, i: number; let second = 0; second++;\nxs.filter(f)[1]; xs.filter(f)[-1]; xs.filter(f)[0.5]; xs.filter(f)[i]; xs.filter(f)[second]; xs.filter(f)['length'];\nxs.filter(f).at(1); xs.filter(f).at(-1); xs.filter(f).at(i); xs.filter(f).at(...[0]); xs.map(f)[0];"},
    // A sequence is its last part, and both branches of a `?:` have to filter.
    {rule: "prefer-find", source: "declare const xs: string[], f: (x: string) => boolean, on: boolean;\n(f(''), xs.filter(f))[0];\n(on ? xs.filter(f) : (xs.filter(f)))[0];\n(on ? xs.filter(f) : xs)[0]; (on ? xs : xs.filter(f)).at(0); (xs.filter(f), xs)[0];", lines: []int{2, 3}},
    // A list that may be missing at the index itself has no `find` to call.
    {rule: "prefer-find", source: "declare const xs: string[], f: (x: string) => boolean;\nxs.filter(f)?.[0]; xs.filter(f)?.at(0); xs.filter?.(f)[0];"},
    {rule: "prefer-includes", source: "declare const xs: string[]; const one = 1;\nxs.indexOf('a') !== -(1);\nxs.indexOf('a') > -one;\nxs.indexOf('a') >= -0;\nxs.indexOf('a') !== 1; xs.indexOf('a') >= -1; xs.indexOf('a') < 1; xs.indexOf('a') !== ('-1' as any);", lines: []int{2, 3, 4}},
    {rule: "prefer-string-starts-ends-with", source: "declare const id: string & { brand: 1 };\nid.indexOf('a') === 0;\n/^a/y.test(id);\n/a$/.test(id);", lines: []int{2, 3, 4}},
    {rule: "prefer-string-starts-ends-with", source: "declare const text: string;\n/a$/y.test(text); /a$/i.test(text);"},
    // A spread may hold the position to start from.
    {rule: "prefer-string-starts-ends-with", source: "declare const text: string, parts: [string];\ntext.indexOf(...parts) === 0; /^a/.test(...parts);"},
    {rule: "prefer-reduce-type-parameter", source: "declare const xs: string[] | undefined;\nxs?.reduce((s, x) => s, {} as Record<string, number>);", lines: []int{2}},
    {rule: "prefer-reduce-type-parameter", source: "interface S { a: number }\ndeclare const xs: string[];\nxs.reduce((s, x) => s, {} as S); xs.reduce((s, x) => s, 'a' as const);"},
    {rule: "promise-function-async", source: promise + "function a(x: boolean) {\n  return x ? p() : 1;\n}\nconst b = () => p();", lines: []int{2, 5}},
    {rule: "promise-function-async", source: promise + "declare function q(): PromiseLike<number>;\nfunction a(): PromiseLike<number> { return q(); } function b() { return q(); }\nfunction c(x: boolean): Promise<number> | number { return x ? p() : 1; }\nfunction d(x: boolean, s: Promise<string>): Promise<number> | Promise<string> { return x ? p() : s; }"},
    {rule: "non-nullable-type-assertion-style", source: "declare const a: 'x' | 'y' | null;\na as 'x' | 'y';", lines: []int{2}},
    {rule: "non-nullable-type-assertion-style", source: "declare const a: string | undefined, b: any[] | undefined, c: { x?: 1 } | null;\na as any; b as string[]; c as {}; a as string | number;"},
    {rule: "no-unsafe-enum-comparison", source: "enum F { A, B }\ndeclare const g: F | string;\ng === 1;\nfunction f<T extends F>(t: T) { return t === 1; }", lines: []int{3, 4}},
    {rule: "no-unsafe-enum-comparison", source: "enum F { A, B } enum C { R = 'r' }\ndeclare const f: F | 0, g: F | string, c: C | 'r';\nf === 0; g === 'x'; c === 'r'; c === C.R;"},
    {rule: "prefer-promise-reject-errors", source: "new Promise((_, reject) => {\n  (() => reject('a'))();\n});", lines: []int{2}},
    {rule: "prefer-promise-reject-errors", source: "new Promise((_, reject) => { { const reject = (x: string) => x; reject('a'); } reject(new Error('a')); });"},
    // The name of a global that the file gives to another value is that value.
    {rule: "prefer-promise-reject-errors", source: "{ const Promise = { reject(reason: string) {} }; Promise.reject('a'); }\nclass Own { constructor(run: (a: 1, reject: (reason: string) => void) => void) {} }\n{ const Promise = Own; new Promise((_, reject) => { reject('a'); }); }"},
    {rule: "no-unsafe-assignment", source: "interface Box<K, V> { k: K; v: V }\n{ const Map = null! as { new (): Box<any, any> }; const box: Box<string, string> = new Map(); }", lines: []int{2}, texts: []string{"box: Box<string, string> = new Map()"}},
    {rule: "related-getter-setter-pairs", source: "class C {\n  static get v(): string { return ''; }\n  set v(x: string) {}\n  static set v(x: number) {}\n}", lines: []int{2}},
    {rule: "related-getter-setter-pairs", source: "class C { static get v(): string { return ''; } set v(x: number) {} }"},

    // An `any` is unsafe by what takes it: `unknown` and `any` may, `Set<string>`
    // may not take a `Set<any>`, and only the first access of a chain is the cause.
    {rule: "no-unsafe-argument", source: "declare const a: any, s: Set<any>, xs: any[], pair: [number, any]; declare class C { constructor(n: number); }\ndeclare function f(n: number, s?: string): void; declare function g(s: Set<string>): void; declare function tag(t: TemplateStringsArray, n: number): void; declare function rest(...n: string[]): void; declare function w(x: unknown, n: number): void;\nf(1, a);\ng(s);\nnew C(a);\ntag`${a}`;\nf(...xs);\nf(...a);\nf(...pair);\nrest('b', a);\nw(a, a);", lines: []int{3, 4, 5, 6, 7, 8, 9, 10, 11}, texts: []string{"a", "s", "a", "a", "...xs", "...a", "...pair", "a", "a"}},
    {rule: "no-unsafe-argument", source: "declare const s: Set<any>; declare function g(s: Set<string>): void;\ng(s);", lines: []int{2}, message: "Unsafe passing of type `Set<any>` to a parameter of type `Set<string>`."},
    {rule: "no-unsafe-argument", source: "declare const a: any, xs: any[], pair: [number, string], s: Set<any>; declare function tag(t: TemplateStringsArray, n: unknown): void;\ndeclare function u(x: unknown, y?: any): void; declare function id<T>(x: T): T; declare function f(n: number, s?: string): void; declare function g(s: Set<unknown>): void;\nu(a, a); id(a); f(...pair); g(s); a(a); tag`${a}`; tag`a`; console.log(a, xs);"},
    {rule: "no-unsafe-call", source: "interface Own extends Function { own: 1 } interface V extends Function { (): void } declare const f: Function, o: Own, v: V;\nf();\nnew f();\nf``;\no();\nfunction g<T extends Function>(t: T) { t(); }\nv(); new v();", lines: []int{2, 3, 4, 5, 6, 7}, texts: []string{"f", "f", "f", "o", "t", "v"}, message: noUnsafeCallFunctionMessage},
    {rule: "no-unsafe-call", source: "declare const f: Function & { own: 1 };\nf();", lines: []int{2}, message: noUnsafeCallFunctionMessage},
    {rule: "no-unsafe-call", source: "interface Typed extends Function { (): number } interface Made extends Function { new (): {} } declare const t: Typed, m: Made;\nt(); new t(); new m(); import('./lib');\n{ interface Function { n: 1 } const own = { n: 1 } as Function; own(); }"},
    {rule: "no-unsafe-member-access", source: "declare const a: any, o: Record<string, number>;\na.b.c.d;\no[a];\na[a];\na().c;\n(a.b).c;\nclass D extends a.B {}", lines: []int{2, 3, 4, 4, 5, 6, 7}, texts: []string{"a.b", "a", "a[a]", "a", "a().c", "a.b", "a.B"}},
    {rule: "no-unsafe-member-access", source: "declare const o: Record<string, number>, x: any; let i: any = 1;\no['b']; o[i++]; o[1];\nclass C implements x.y.Z {}\ninterface J extends x.y {}"},
    {rule: "no-unsafe-enum-comparison", source: "enum F { A, B }\ndeclare const f: F, n: number;\nf < 1;\nn >= f;\nf <= n;\nn > f;\nswitch (f) {\n  case 1:\n  case F.A:\n  default:\n}", lines: []int{3, 4, 5, 6, 8}, texts: []string{"f < 1", "n >= f", "f <= n", "n > f", "1"}},
    {rule: "no-unsafe-enum-comparison", source: "enum F { A, B }\ndeclare const f: F, n: number;\nf + 1; f < F.B; n < 1; switch (f) { case F.A: default: } switch (n) { case 1: }"},
    {rule: "no-unsafe-return", source: "declare const a: any, xs: any[], s: Set<any>, p: Promise<any>;\nfunction f() { return a; }\nconst g = () => a;\nconst h: () => string = () => a;\nfunction i(): Set<string> { return s; }\nasync function j(): Promise<number> { return p; }\nconst k = async () => a;\nfunction l(): string[] { return xs; }\nfunction* m(): Generator<1, string> { return a; }\nconst n = () => xs;\nasync function q(): Promise<Set<string>> { return s; }", lines: []int{2, 3, 4, 5, 6, 7, 8, 9, 10, 11}, texts: []string{"a", "a", "a", "s", "p", "a", "xs", "a", "xs", "s"}},
    {rule: "no-unsafe-return", source: "declare const s: Set<any>;\nfunction i(): Set<string> { return s; }", lines: []int{2}, message: "Unsafe return of type `Set<any>` from a function that promises `Set<string>`."},
    {rule: "no-unsafe-return", source: "declare const a: any, xs: any[], s: Set<any>, p: Promise<any>;\nfunction f(): unknown { return a; } function g(): any { return a; } function h(): void { return a; } const i: () => unknown = () => a;\nfunction j(): unknown[] { return xs; } function k(): any[] { return xs; } const l = () => xs.length; function w() { return; }\nasync function m(): Promise<unknown> { return p; } async function n(): Promise<any> { return a; } const o: () => string | Promise<any> = async () => a;\nfunction* q(): Generator<1, unknown> { return a; } function* r(): Iterable<1> { return a; } function t(): Set<unknown> { return s; } function u() { return s; } function v(): Promise<any> { return p; }\ninterface Own extends Iterable<1> {} function* y(): Own { return a; } const x: () => unknown = function () { return a; }; function z(): unknown { return xs; } const b: () => void | Promise<void> = () => a;"},

    // `??` replaces `||` only where the left side can be missing and the value counts.
    {rule: "prefer-nullish-coalescing", source: "declare const a: string | undefined, u: unknown; let b: number | null = null as number | null;\nconst x = a || 'b';\nb ||= 1;\nconst y = a ? a : 'b';\nconst z = u || 1;\nfunction f<T extends string | null>(t: T) { return t || 'a'; }\nconst w = (a || 'b') && 1;", lines: []int{2, 3, 4, 5, 6, 7}, texts: []string{"||", "||=", "a ? a : 'b'", "||", "||", "||"}},
    {rule: "prefer-nullish-coalescing", source: "declare const a: string | undefined, n: number, s: string;\nconst x = n > 1 || n < 0, y = s || 'a', z = s ? s : 'a'; let t = s; t ||= 'a';\nif (a || n || s) {} while (!(n && (a || s))) { break; } const w = (a || n) ? 1 : 2;"},

    // Each operand of a tested chain is judged once.
    {rule: "strict-boolean-expressions", source: "declare const n: number, f: boolean;\nif (n && f) {}\nif (f || (f && n)) {}\nconst x = f && n;\nconst y = n && f && n;\nwhile (!(n || f)) {}", lines: []int{2, 3, 5, 6}, texts: []string{"n", "n", "n", "n"}},
    {rule: "strict-boolean-expressions", source: "function f<T extends boolean, U extends string>(t: T, u: U) {\n  if (t) {}\n  if (u) {}\n}", lines: []int{3}, texts: []string{"u"}},

    {rule: "use-unknown-in-catch-callback-variable", source: promise + "p().catch((err) => {});", lines: []int{2}},
    {rule: "use-unknown-in-catch-callback-variable", source: promise + "p().catch((err: unknown) => {});"},
    {rule: "use-unknown-in-catch-callback-variable", source: promise + "p().catch((...args: [any]) => {});\np().then(() => {}, (...args: any[]) => {});", lines: []int{2, 3}, texts: []string{"[any]", "any[]"}},
    {rule: "use-unknown-in-catch-callback-variable", source: promise + "p().catch((...args: [unknown]) => {}); p().catch((...args: [reason: unknown]) => {}); p().then(() => {}, (...args: unknown[]) => {});"},
    // Each function the argument may be is a callback, and `this` takes no reason.
    {rule: "use-unknown-in-catch-callback-variable", source: promise + "declare const on: boolean;\np().catch(on ? (a) => {} : (b: Error) => {});\np().catch((on && ((c: unknown) => {})) || ((d) => {}));\np().catch((0, (e) => {}) as () => void);", lines: []int{3, 3, 4, 5}, texts: []string{"a", "Error", "d", "e"}},
    {rule: "use-unknown-in-catch-callback-variable", source: promise + "p().catch(function (this: void, e: unknown) {}); p().catch(function (this: void) {}); p().then(...[() => {}], (f) => {});\np().catch(function (this: void, e: any) {});", lines: []int{3}, texts: []string{"any"}},

    // The type of a hook tells that it hands a query result on.
    {rule: "tanstack-query/no-rest-destructuring", source: "type UseQueryResult<T> = { data: T; status: string }; declare function useTodos(): UseQueryResult<1>; declare function useOther(): { data: 1; status: string };\nconst { data, ...rest } = useTodos();\nconst all = useTodos();\nconst copy = { ...all };\nconst { data: own, ...others } = useOther();", lines: []int{2, 4}, texts: []string{"{ data, ...rest }", "...all"}},
    // One path without a value is enough, since the cache takes no `undefined`.
    {rule: "tanstack-query/no-void-query-fn", source: query + "use({ queryFn: () => {} });\nuse({ queryFn: async () => { return; } });\nuse({ queryFn: load });\nuse({ queryFn: () => { if (flag) return; return 1; } });\nuse({ queryFn() {} });\n{ const queryFn = load; use({ queryFn }); }", lines: []int{2, 3, 4, 5, 6, 7}, texts: []string{"() => {}", "async () => { return; }", "load", "() => { if (flag) return; return 1; }", "queryFn() {}", "queryFn"}},
    {rule: "tanstack-query/no-void-query-fn", source: query + "use({ queryFn: () => 1 }); use({ queryFn: async () => null }); use({ queryFn: unknown }); use({ queryFn: () => { load(); throw new Error(); } }); use({ select: () => {} });"},
    // The hook awaits any thenable, and one may promise itself.
    {rule: "tanstack-query/no-void-query-fn", source: query + "interface Own { then(done: (value: Own) => void): void } declare const a: PromiseLike<void>, b: PromiseLike<number>, c: Own;\nuse({ queryFn: () => a });\nuse({ queryFn: () => b }); use({ queryFn: () => c });", lines: []int{3}, texts: []string{"() => a"}},
    // RTK Query has an option of the same name, which may return nothing.
    {rule: "tanstack-query/no-void-query-fn", source: "declare const builder: { query(options: object): void };\nbuilder.query({ queryFn: () => {} });"},
  }

  // The two ring modules take one name from each other, so it stands for nothing.
  files := map[string]string{
    "src/lib.ts":    "/** @deprecated Use newFn instead. */\nexport function oldFn(): number { return 1; }\nexport function newFn(): number { return 1; }\nexport const box = {\n  /** @deprecated */\n  oldField: 1,\n  freshField: 2,\n};\n",
    "src/again.ts":  "/** @deprecated Import it from lib. */\nexport { newFn as movedFn } from './lib';\nexport { oldFn as passedFn } from './lib';\n",
    "src/star.ts":   "export * as lib from './lib';\n/** @deprecated */\nexport default function old() {}\n",
    "src/ring-a.ts": "export { ring } from './ring-b';\n",
    "src/ring-b.ts": "export { ring } from './ring-a';\n",
  }
  names := []string{"src/lib.ts", "src/again.ts", "src/star.ts", "src/ring-a.ts", "src/ring-b.ts"}
  nameOf := func(index int) string {
    if rows[index].tsx {
      return fmt.Sprintf("row%d.tsx", index)
    }
    return fmt.Sprintf("row%d.ts", index)
  }
  for index, row := range rows {
    name := "src/" + nameOf(index)
    names = append(names, name)
    files[name] = row.source + "\nexport {};\n"
  }
  config, err := json.Marshal(map[string]any{
    "compilerOptions": map[string]any{
      "jsx": "preserve", "module": "commonjs", "strict": true, "target": "ES2022", "rootDir": "src", "outDir": "dist",
    },
    "files": names,
  })
  if err != nil {
    t.Fatal(err)
  }
  files["tsconfig.json"] = string(config)

  root := memoryProjectRoot(t)
  program, diagnostics, err := loadMemoryProgram(t, root, files, loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
  if program != nil {
    defer program.close()
  }
  if err != nil || len(diagnostics) != 0 || program == nil || program.checker == nil {
    t.Fatalf("load: program %v, diagnostics %v, error %v", program != nil, diagnostics, err)
  }
  sources := map[string]*shimast.SourceFile{}
  for _, file := range program.userSourceFiles() {
    sources[path.Base(string(file.FileName()))] = file
  }

  engines := map[string]*Engine{}
  for index, row := range rows {
    rule := row.rule
    if !strings.Contains(rule, "/") {
      rule = "typescript/" + rule
    }
    engine := engines[rule]
    if engine == nil {
      if engine, err = newRuleSnapshotEngine(rule, nil); err != nil {
        t.Fatal(err)
      }
      engine.SetCurrentDirectory(root)
      engines[rule] = engine
    }
    file := sources[nameOf(index)]
    if file == nil {
      t.Fatalf("the Program holds no %s", nameOf(index))
    }
    var lines []int
    var texts []string
    for _, finding := range engine.Run([]*shimast.SourceFile{file}, program.checker) {
      lines = append(lines, 1+strings.Count(file.Text()[:finding.Pos], "\n"))
      texts = append(texts, file.Text()[finding.Pos:finding.End])
      if row.message != "" && finding.Message != row.message {
        t.Errorf("%s on %q says %q, want %q", rule, row.source, finding.Message, row.message)
      }
    }
    if !reflect.DeepEqual(lines, row.lines) || row.texts != nil && !reflect.DeepEqual(texts, row.texts) {
      t.Errorf("%s on %q reports lines %v %q, want %v %q", rule, row.source, lines, texts, row.lines, row.texts)
    }
    if len(lines) != 0 {
      recordBehavioralWitness(t, rule, behavioralWitnessChecker)
    }
  }
}
