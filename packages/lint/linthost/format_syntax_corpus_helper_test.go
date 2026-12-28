package linthost

import (
  "strings"
  "testing"
  "unicode/utf8"
)

// syntaxSource is one file of the syntax corpus.
type syntaxSource struct {
  name, ext, text string
}

// formatSyntaxCorpus returns valid sources that together hold every kind of node
// the parser makes, with comments and spacing no formatter would write. A § is a
// backtick.
func formatSyntaxCorpus() []syntaxSource {
  sources := []syntaxSource{
    {"statements", ".ts", `#!/usr/bin/env node
'use strict'
// line comment
/* block */ var a = 1, b, c /* c */ = 2 // tail
let d: number | undefined, e!: string
const { f, g: { h = 1, ...i }, ['j']: j, "k-l": k, 0: zero } = a, [l, , m = 2, [n], ...o] = b
;
;[a, b] = [b, a]
;({ a: b, c = 1, ...d } = e)
;(function () {})()
{ a; { b } }
{}
if (a) b; else if (c) { d } else e
if (a) /* then */ { b } // after then
// before else
else { c }
for (var p = 0, q = 1; p < q; p++, q--) a
for (;;) { break }
for (const r of a) continue
for (const s in a) { if (s) continue }
async function forAwait() { for await (const t of a) b(t) }
outer: inner: while (a) { if (b) continue outer; else break inner }
do { a } while (b) c
do a; while (b)
switch (a) { case 1: case 2: { b } case 'x': b; break; /* none */ default: c }
switch (a) {}
try { a } catch { b }
try { a } catch (error) { b } finally { c }
try { a } finally { /* nothing */ }
with (a) b
function bare() { return; }
function sequence() { return a, b }
function thrower() { throw new Error('x') }
debugger
global;
{ a }
using resource = a
async function dispose() { await using resource = a }
`},
    // Heads and bodies without braces that are too wide together.
    {"wide bodies", ".ts", `if (!files.existsSync(entry)) throw new Error(§The preparation entry was not found: ${entry}§)
if (a) {} else if (!files.existsSync(entry)) throw new Error(§The preparation entry was not found: ${entry}§)
if (!files.existsSync(entry)) {} else throw new Error(§The preparation entry was not found: ${entry}§)
while (!files.existsSync(entry)) throw new Error(§The preparation entry was not found: ${entry}§)
for (; !files.existsSync(entry); ) throw new Error(§The preparation entry was not found: ${entry}§)
for (const item of files.existsSync(entry)) throw new Error(§The preparation entry was not found: ${entry}§)
for (const item in files.existsSync(entry)) throw new Error(§The preparation entry was not found: ${entry}§)
do throw new Error(§The preparation entry was not found: ${entry}§); while (!files.existsSync(entry))
with (files.existsSync(entry)) throw new Error(§The preparation entry was not found: ${entry}§)
`},
    {"expressions", ".ts", `a = b ? c : d ? e : f
a = (b ?? c) ? d : e
a = b ?? c ? d : e
a = b || c && d | e ^ f & g == h != i === j !== k < l
a = m > n <= o >= p << q >> r >>> s + t - u * v / w % x ** y
a += b; a -= b; a *= b; a /= b; a %= b; a **= b; a <<= b; a >>= b; a >>>= b
a &= b; a |= b; a ^= b; a &&= b; a ||= b; a ??= b
a = +b - -c + +d - --e + ++f, g++, h--
a = !b, ~c, !!d, void 0, typeof e, delete f.g, delete f[h]
a = b in c && b instanceof d
a = b.c?.d?.[e]?.(f)!.g!![h]
a = new B, new B(), new B.C(d), new (e())(), new.target
a = b(c, ...d)(e)[f](g)
a = import('x'), import.meta.url
a = [, a, , ...b, ], [], [,], [a, b, ,], [
  a, , ]
a = f([a, , ], [, ], [1, , 2, , ], b)
a = { b, c: 1, 'd-e': 2, "f": 3, 4: 5, [g]: 6, h() { return 1 }, get i() { return 1 }, set i(v) {}, async j() {}, *k() {}, async *l() {}, ...m, 'n'() {}, }
a = {}
a = (b, c)
a = ((d))
a = b => c
a = (b) => ({ c })
a = async b => await b
a = async (b, { c }, [d], ...e) => { await b }
a = async (b) => b, function* () { yield (b) => b; return (b) => b }
a = { get 'b'() { return 1 }, async 'c'() {}, set "d"(e) {} }
a = <T>(b: T): b is T => !!b
a = function () {}, function named() {}, async function () {}, function* () { yield; yield a; yield* b }, async function* () {}
a = class {}, class Named extends (b) {}
a = 0xff + 0b1 + 0o7 + 1_000 + 1e10 + .5 + 5. + 1n
a = 'single' + "double" + 'it\'s' + "say \"x\"" + '"' + "'" + '\u{1F600}\n'
a = /[/'"]+\/(?<n>x)/giu.test(b)
a = b / c / d
a = §plain 'x' "y"§ + §a${b}c${ { d: §n${e}m§ } }f
  ;  g§ + tag§x${y}§ + a.b<string>§z§
a = <any>b, b as any as string, b satisfies C, b!, <const>['x']
a = f<string>(b), new Map<string, number>(), g<T>
a = (b as any).c, (<any>b).c, (() => {})(), (function () {})(), (class {}).name
async function f() { (await b).c; await (a, b) }
a = b /* one */ + /* two */ c // three
  + d
a = b
  .c() // first
  .d() /* second */
  .e()
a = f(/* only */), f(a /* after */, /* before */ b), f(
  // lead
  a,
  b // tail
)
a = { /* only */ }, [ /* only */ ], { // head
  b, // tail b
  /* pre */ c }
a = b ? /* yes */ c : /* no */ d
a = callback(b, async function () { await c }, (d) => { e })
a = { b: { c: [1, 2, { d: 3 }], e: (f) => { g } }, h: [[1], [2]] }
`},
    {"functions and classes", ".ts", `function f<const T extends object = {}, U = T>(this: Window, a: T, b?: U, c = 1, { d, e = 2 }: D = {}, [g]: G, ...h: U[]): asserts a is T {}
function overload(a: string): void
function overload(a: number): void
function overload(a: any) { /* impl */ }
declare function ambient(a: any): asserts a
function *generator() {}
@dec @dec2() export class A<in T, out U> extends B<T> implements C, D<U> {
  static #count = 0; declare x: number; readonly y = 1; static z?: string; w!: string; 'quoted' = 1; [computed] = 2; 3 = 4
  accessor v = 1
  private static readonly all: string[] = []
  ;
  [key: string]: any
  static { this.#count++; super.x }
  constructor(private a: string, public readonly b = 1, @inject() protected c?: C) { super(a) }
  get g(): number { return 1 }
  set g(v) {}
  @dec() method?<V>(a: V): void
  async *gen() { yield* super.gen() }
  #private() { return #count in this }
  override over() {}
  static async 's'() {} // tail
  /* last */
}
class Semicolons { ; a = b; *c() {} d = 1; ['e'] = 2; get; f; static; g; i = 1; in; j = 2; instanceof; 'set'; h }
abstract class E { abstract a: string; protected abstract b(): void; }
class Wide<TFirst extends object, TSecond = TFirst> extends Base<TFirst> {}
class Empty extends class {} {}
@decorator({ a: 1 })
class Decorated { @a b; @c() d() {} @e get f() { return 1 } constructor(@g h, @i() j) {} }
export default class extends A {}
`},
    {"types", ".ts", `type A = string | number & boolean | (() => void) | null | undefined | void | never | unknown | any | object | symbol | bigint
type B<T> = T extends (infer U extends string)[] ? U : T extends Promise<infer V> ? V : never
type C = { readonly [K in keyof A as §get${K}§]?: A[K] }
type D = { -readonly [K in keyof A]-?: A[K] }
type E = { a: string, b?: number; c(): void; readonly d: 1; [k: string]: any; (x: number): void; new (x: number): E; get e(): string; set e(v: string); 'f-g': 1, "h": 2 }
type F = [a: string, b?: number, ...rest: boolean[]] | [string, number?, ...boolean[]] | []
type G = typeof import('x') | import('y').Z<string> | import("z", { with: { "resolution-mode": "import" } }).W
type H = typeof globalThis.x<string> | readonly string[] | -1 | 1n | 'lit' | §tpl${string}x§ | true | false
type I = new (...args: any[]) => any
type J = abstract new <T>(a: T) => T
type L = (this: void, a?: number, ...b: string[]) => a is string
type M = A['b'][number]
type N = | 'a' | 'b'
type O = & A & B
type P = /* lead */ { /* only */ } | /* mid */ {} // tail
type Q = {
  a: string // tail a
  /* pre */ b: number
  // last
}
interface R<T = any> extends A.B<T>, C { }
interface S { a: string, b: number }
interface T { (): void; new (): R; <T>(a: T): T; readonly a: 1; 'b'?(): void; get c(): 1; d(): this }
interface Names { "new"(): void; "get": 1; "set"; static; e; readonly; f }
interface Lines {
  "get"
  a: 1
  "static"
  b(): void
  "new"<T>(): T
  (): void
}
declare let x: this | (A)[] | ((a: string) => void)[] | (new () => void)
declare const y: unique symbol
enum V { A, B = 1, 'C-D' = "x", "E" = B << 2, }
const enum W { }
declare enum X { A }
let z: Array<Map<string, Set<number>>> = new Map<A, B<C<D>>>()
`},
    {"modules", ".ts", `/// <reference types="node" />
/** Header. */
import 'side-effect'
import def from "d"
import * as ns from 'n'
import def2, { a, type b, default as c, 'string name' as e } from './m' // tail
import def3, * as ns2 from "n2"
import type { T } from 't'
import type U from 'u'
import {} from 'empty'
import json from './x.json' with { type: 'json', "a-b": "c" }
import defer * as lazy from 'lazy'
import type def4, { q, r } from 'q'
import defer { s, t } from 's'
import source { u } from 'u'
export import def5, { w } from 'w'
export import type { x2 } from 'x2'
import req = require('r')
import type req2 = require('r2')
import alias = A.B.C
export import alias2 = A.B
export { a, type b, c as default, e as 'string name' }
export { z, y as x } from './f'
export {}
export * from './all'
export * as all from './all2'
export type { V } from './v'
export type * from './w'
export const g = 1, h = 2
export function i() {}
export async function j() {}
export default interface K {}
export default a
export = a
export as namespace Global
declare module 'ambient' { export const a: 1 }
declare module 'short'
declare global { interface Window { a: 1 } }
namespace L.M.N { export const a = 1; /* tail */ }
declare namespace O { let b: 1 }
namespace P {}
`},
    {"jsx", ".tsx", `const a = <div className='x' data-a="it's" {...props} b={1} c={"s"} d=<i/> svg:href="y" disabled>text {value} &nbsp; {/* comment */} {...children}
  multi line   text
  <b>bold</b>{' '}<></>
  <><Foo.Bar<string> a={<p>n</p>} render={() => <a/>} /></>
  <ns:tag />
</div>
const f = <T,>(x: T) => x
const g = cond ? <a/> : <b>{a ? <c/> : null}</b>
const h = cond && <div>{list.map(item => <li key={item.id} onClick={() => { go(item) }}>{item.name}</li>)}</div>
function C() { return <this.tag a = "1" // c
  /* d */ b = { 2 } /> }
`},
    {"javascript", ".js", `/** @import { z, b } from './t' */
/** @typedef {{a:'x',b?:string}} T */
/** @typedef {import('./m').T} U */
/**
 * @callback C
 * @param {'a'|'b'} p
 * @returns {void}
 */
/**
 * @template {'a'|'b'} T
 * @param {T} x - text
 * @param {...string} y
 * @returns {x is string}
 */
function f(x, ...y) { return /** @type {any} */ (x) }
/** @type {string[]} */
const a = /** @satisfies {string[]} */ (['x'])
class A extends B {
  /** @type {'x'} */ a
  /** @private @readonly */ b = 1
  /** @param {any} a */ m(a) {}
}
module.exports = { a, f }
exports.b = 1
A.prototype.c = function () {}
module.exports.d = class {}
`},
    {"module typescript", ".mts", `import value from './value.mjs'
const f = <T,>(x: T) => x
await value
export { f }
`},
    {"common typescript", ".cts", `import value = require('./value.cjs')
const f = <T extends object>(x: T) => value(x)
export = f
`},
    {"declarations", ".d.ts", `export declare const a: string
export declare function b(c: number): void
declare class D { private e; constructor(f: string); static g(): void }
export {}
`},
  }
  for i := range sources {
    sources[i].text = strings.ReplaceAll(sources[i].text, "§", "`")
  }
  return sources
}

// syntaxUnits returns every unit of text, which is the text of the file at path.
func syntaxUnits(t *testing.T, path, text string) []syntaxUnit {
  t.Helper()
  var units []syntaxUnit
  whole := wholeSyntax(parseSourceText(t, path, text))
  literals, _ := whole.walk(false)
  whole.eachUnit(literals, func(unit syntaxUnit) { units = append(units, unit) })
  return units
}

// brokenTexts returns what is left of text, which is the text of the file at
// path, when one of its units is missing, and when it ends in front of a unit or
// inside of one. A shorter name is only another name, so names are not cut. Of a
// long unit the places near both ends are cut.
func brokenTexts(t *testing.T, path, text string) []string {
  t.Helper()
  const near = 4
  var texts []string
  known := map[string]bool{}
  add := func(broken string) {
    if !known[broken] {
      known[broken] = true
      texts = append(texts, broken)
    }
  }
  for _, unit := range syntaxUnits(t, path, text) {
    add(text[:unit.start] + text[unit.end:])
    add(text[:unit.start])
    written := text[unit.start:unit.end]
    if first := written[0]; isSyntaxWord(first) && first != '#' && (first < '0' || first > '9') && !strings.Contains(written, "\\") {
      continue
    }
    for inside := 1; inside < len(written); inside++ {
      if (inside <= near || inside >= len(written)-near) && utf8.RuneStart(written[inside]) {
        add(text[:unit.start+inside])
      }
    }
  }
  return texts
}

// unfinishedTokens returns sources with the extension ext that hold a token
// without its end, once at the end of the text and once in front of a line.
func unfinishedTokens(ext string) []string {
  values := []string{
    "1e", "1e+", "1.e-", "0x", "0b", "0o", "1_", "0xn", "1_n", ".", "'b", "\"b\\", "'\\x1", "'\\u{1",
    "`b", "`b${", "`b${c", "`b${c}", "`b${c}d${e}", "/b", "/b[c", "/b\\", "/* b", "b\\u", "b\\u{6", "\\u{", "#", "@",
  }
  if ext == ".tsx" {
    values = []string{"<", "<b.", "<b c=", "<b c=\"d", "<b c='d", "<b c={", "<b>c", "<b>{c", "<b>c</", "<>c"}
  }
  var texts []string
  for _, value := range values {
    texts = append(texts, "const a = "+value, "const a = "+value+"\nrun(a);\n")
  }
  return texts
}

// syntaxPieces returns the source and each of its top-level statements as a file
// of its own. JSDoc in JavaScript declares statements inside comments, so such a
// source stays whole.
func syntaxPieces(t *testing.T, source syntaxSource) []string {
  t.Helper()
  file := parseSourceText(t, "/project/main"+source.ext, source.text)
  if diagnostics := file.Diagnostics(); len(diagnostics) != 0 {
    t.Fatalf("the corpus has a syntax error at %d: %q", diagnostics[0].Pos(), source.text[diagnostics[0].Pos():])
  }
  pieces := []string{source.text}
  if source.ext == ".js" {
    return pieces
  }
  for _, statement := range file.Statements.Nodes {
    pieces = append(pieces, strings.TrimLeft(source.text[statement.Pos():statement.End()], " \n")+"\n")
  }
  return pieces
}
