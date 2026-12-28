package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestUnicornRulesReadTheMeaningOfANameAndItsPlace verifies the unicorn rules
// judge what a name refers to, who uses the value and what the advice would
// change.
//
// The rules once compared text alone. A local `Map` was the built-in, a sorted
// array nobody read should have been `toSorted()`, `JSON.stringify(a, null, 2)`
// fit `Response.json`, and `export … from "fs"` was no import.
//
//  1. Give each rule the forms it missed or the message it owes.
//  2. Give it the near forms whose name, place or effect is another one.
//  3. Compare the reported text of each source, in order.
//  4. Require that a fix never writes `Number` where that name is local, and
//     that a replacement keeps its dollar signs.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed TypeScript and returns its findings.
// @evidence contracts/testing.md#independent-expectations The language's scoping and evaluation rules and the documentation of each unicorn rule decide every authored row.
// @evidence contracts/testing.md#distinguishing-cases Every rule has a row it reports and a row of near forms it must leave alone.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a disk project.
func TestUnicornRulesReadTheMeaningOfANameAndItsPlace(t *testing.T) {
  rows := []struct {
    rule, source string
    want         []string
  }{
    {"unicorn/new-for-builtins", "Array(1); Map(); new String('a'); (Set)(); new Symbol();", []string{"Array(1)", "Map()", "new String('a')", "(Set)()", "new Symbol()"}},
    {"unicorn/new-for-builtins", "import { Date } from 'd'; Date(); { class Map {} Map(); } function f(Array, Error) { Array(1); Error('a'); } a.Array(1); String(1); new RegExp('a');", nil},
    {"unicorn/no-new-array", "new Array(1); new (Array)();", []string{"new Array(1)", "new (Array)()"}},
    {"unicorn/no-new-array", "new Array2(); { class Array {} new Array(1); } Array(1);", nil},
    {"unicorn/no-instanceof-builtins", "a instanceof Array; a instanceof (Function); a instanceof String; a instanceof Number; a instanceof Boolean; a instanceof BigInt; a instanceof Symbol;", []string{"a instanceof Array", "a instanceof (Function)", "a instanceof String", "a instanceof Number", "a instanceof Boolean", "a instanceof BigInt", "a instanceof Symbol"}},
    {"unicorn/no-instanceof-builtins", "a instanceof B; a instanceof b.Array; { class Array {} a instanceof Array; } 'a' in Array;", nil},
    {"unicorn/custom-error-definition", "class A extends Error { constructor() { f(); } } class B extends TypeError { constructor() { () => super(); } }", []string{"class A extends Error { constructor() { f(); } }", "class B extends TypeError { constructor() { () => super(); } }"}},
    {"unicorn/custom-error-definition", "class A extends Error {} class B extends Error { constructor() { super(); } } { class Error {} class C extends Error { constructor() { f(); } } }", nil},
    {"unicorn/error-message", "new Error; new TypeError(); Error(''); new Error(``); new AggregateError(a); new AggregateError(a, '');", []string{"new Error", "new TypeError()", "Error('')", "new Error(``)", "new AggregateError(a)", "new AggregateError(a, '')"}},
    {"unicorn/error-message", "new Error('a'); new Error(a); Error(`${a}`); new AggregateError(a, 'b'); new Error(...a); new AggregateError(...a); new B(); { class Error {} new Error(); }", nil},
    {"unicorn/no-console-spaces", "console.log('a ', b, ' c'); console.error(`d `, e);", []string{"'a '", "' c'", "`d `"}},
    {"unicorn/no-console-spaces", "console.log(' a', b, 'c '); console.log('a  ', b); console.log(' ', a); console.table('a ', b); a.console.log('a ', b); { const console = f; console.log('a ', b); }", nil},
    {"unicorn/no-invalid-fetch-options", "fetch(u, { body }); fetch(u, { body: b, method: 'head' }); new Request(u, { method: `GET`, body: b }); fetch(u, { method: 'POST', method: 'get', body: b }); fetch(u, { ...o, method: 'GET', body: b });", []string{"fetch(u, { body })", "fetch(u, { body: b, method: 'head' })", "new Request(u, { method: `GET`, body: b })", "fetch(u, { method: 'POST', method: 'get', body: b })", "fetch(u, { ...o, method: 'GET', body: b })"}},
    {"unicorn/no-invalid-fetch-options", "fetch(u); fetch(u, o); fetch(u, { body: undefined }); fetch(u, { body: null, method: 'GET' }); fetch(u, { body: b, ...o }); fetch(u, { body: b, method: m }); fetch(u, { body: b, method() {} }); fetch(...a, { body: b }); Request(u, { body: b }); a.fetch(u, { body: b }); { const fetch = f; fetch(u, { body: b }); }", nil},
    {"unicorn/prefer-global-this", "window.a; self.b = 1; f({ global }); export default self;", []string{"window", "self", "global", "self"}},
    {"unicorn/prefer-global-this", "window.addEventListener('click', f); window.addEventListener(a, f); window.onclick = f; self.innerWidth; global.name; b[window];", []string{"window", "window", "window", "self", "global", "window"}},
    {"unicorn/prefer-global-this", "typeof window; window[a]; window.innerWidth; window.addEventListener('resize', f); window.dispatchEvent(new Event('load')); window.onload = f; self.postMessage(1); self.addEventListener('click', f);", nil},
    {"unicorn/prefer-global-this", "import { global } from 'g'; global.c; const a = { window: 1, self() {} }; b.window; function f(self) { return self; } type T = typeof window; type U = typeof window.a; interface I { self: window } self: for (;;) break self;", nil},
    {"unicorn/prefer-module", "require('a'); f(__dirname, { __filename });", []string{"require('a')", "__dirname", "__filename"}},
    {"unicorn/prefer-module", "import { createRequire } from 'm'; const require = createRequire(u); require('a'); const __dirname = d; f(__dirname, a.__filename); a.require('b'); import.meta.dirname;", nil},
    {"unicorn/prefer-native-coercion-functions", "a.map((v) => String(v)); a.map((v) => { return Number(v); }); a.map(function (v) { return Boolean((v)); });", []string{"(v) => String(v)", "(v) => { return Number(v); }", "function (v) { return Boolean((v)); }"}},
    {"unicorn/prefer-native-coercion-functions", "a.map(async (v) => String(v)); a.map(function* (v) { return String(v); }); a.map((v = 1) => String(v)); a.map((...v) => String(v)); a.filter((v): v is string => Boolean(v)); a.map((v) => String(w)); a.map((v, w) => String(v)); a.map((v) => b.String(v)); { const String = f; a.map((v) => String(v)); }", nil},
    {"unicorn/prefer-structured-clone", "JSON.parse(JSON.stringify(a)); JSON.parse((JSON.stringify(b)));", []string{"JSON.parse(JSON.stringify(a))", "JSON.parse((JSON.stringify(b)))"}},
    {"unicorn/prefer-structured-clone", "JSON.parse(JSON.stringify(a, r)); JSON.parse(JSON.stringify(a), r); JSON.parse(JSON.stringify(...a)); JSON.parse(a); JSON5.parse(JSON.stringify(a)); { const JSON = f; JSON.parse(JSON.stringify(a)); }", nil},
    {"unicorn/prefer-response-static-json", "new Response(JSON.stringify(a)); new Response(JSON.stringify(b), { status: 1 });", []string{"new Response(JSON.stringify(a))", "new Response(JSON.stringify(b), { status: 1 })"}},
    {"unicorn/prefer-response-static-json", "new Response(JSON.stringify(a, null, 2)); new Response(JSON.stringify(...a)); new Response(); new Response; new Response(a); Response(JSON.stringify(a)); { class Response {} new Response(JSON.stringify(a)); }", nil},
    {"unicorn/prefer-set-size", "const a = new Set(b); [...a].length; [...new Set(b)].length; function f(c: Set<number>, d: ReadonlySet<number> = e) { return [...c].length + [...d!].length; } let g: Set<string> = h; [...g].length;", []string{"[...a].length", "[...new Set(b)].length", "[...c].length", "[...d!].length", "[...g].length"}},
    {"unicorn/prefer-set-size", "[...'abc'].length; [...a].length; let b = new Set(); [...b].length; const c = [1]; [...c].length; function f(d: Map<a, b>, { e }: Set<number>) { return [...d].length + [...e].length; } [...new Set(a), 1].length; [...new Set(a)].size; { class Set {} [...new Set(a)].length; }", nil},

    {"unicorn/no-array-reverse", "const a = b.reverse(); f(c.reverse()); d.reverse().map(e);", []string{"b.reverse()", "c.reverse()", "d.reverse()"}},
    {"unicorn/no-array-reverse", "a.reverse(); (b.reverse()); c.reverse()!; f(d.reverse(1), e.reverse);", nil},
    {"unicorn/no-array-sort", "const a = b.sort(); f(c.sort(g)); d.sort().map(e);", []string{"b.sort()", "c.sort(g)", "d.sort()"}},
    {"unicorn/no-array-sort", "a.sort(); (b.sort(c)); f(d.sort(1, 2), e.sort);", nil},
    {"unicorn/prefer-array-find", "a = b.filter(f)[0]; c(b.filter(f)[0].d);", []string{"b.filter(f)[0]", "b.filter(f)[0]"}},
    {"unicorn/prefer-array-find", "b.filter(f)[0] = 1; b.filter(f)[0]++; delete b.filter(f)[0]; [b.filter(f)[0]] = c; b.filter(f)[1];", nil},
    {"unicorn/prefer-regexp-test", "while (a.match(r)) {} do {} while (r.exec(b)); for (; (c.match(r) && d); ) {} if (e || f.match(r)) {} !g.match(r); h.match(r) ? 1 : 2;", []string{"a.match(r)", "r.exec(b)", "c.match(r)", "f.match(r)", "g.match(r)", "h.match(r)"}},
    {"unicorn/prefer-regexp-test", "for (a.match(r); ; b.match(r)) {} for (const c of d.match(r)) {} while (e.match(r) ?? f) {} if ((g = h.match(r))) {} i = j.match(r) || k; if (l) m.match(r);", nil},
    {"unicorn/no-useless-length-check", "while (a.length > 0 && a.forEach(f)) {} (b.length > 0 && b.forEach(f));", []string{"a.length > 0", "b.length > 0"}},
    {"unicorn/no-useless-length-check", "x = a.length === 0 || a.every(f); x = b.every(f) || 0 == b.length; x = c && (d.e.length !== 0 && d.e.some(f)) && g; x = h.some(f) && h.length != 0; x = this.i.length > 0 && this['i'].some(f); x = j || k.length > 0 && k.some(f);", []string{"a.length === 0", "0 == b.length", "d.e.length !== 0", "h.length != 0", "this.i.length > 0", "k.length > 0"}},
    {"unicorn/no-useless-length-check", "x = a.length === 0 || a.some(f); x = a.length === 0 && a.every(f); x = a.length > 0 || a.some(f); x = a.length > 0 && b && a.some(f); x = a.length > 0 && b.some(f); x = a.length > 1 && a.some(f); x = 0 > a.length && a.some(f); a.forEach(f) && a.length > 0; a.length === 0 || a.forEach(f);", nil},
    {"unicorn/no-useless-length-check", "x = a?.length > 0 && a.some(f); x = a.length > 0 && a?.some(f); x = a.length > 0 && a.some?.(f); x = a?.b.length > 0 && a?.b.some(f); x = a().length > 0 && a().some(f); x = a.length === 0 || a?.every(f);", nil},
    {"unicorn/no-useless-length-check", "c = a.length > 0 && a.forEach(f); a && a.some(f); !a && b; a() && b; a.length && a.some(f);", nil},
    {"unicorn/no-useless-length-check", "x = 0 !== a.length && a.some(f);", []string{"0 !== a.length"}},
    {"unicorn/no-useless-length-check", "x = a.size > 0 && a.some(f); x = a.length > 0 || a.every(f); x = a.length !== 0 || a.every(f); x = a.length === 0 && a.some(f);", nil},
    {"unicorn/explicit-length-check", "if (a.length) {} !b.size; c.length && d; e || f.length; while ((g.length)) {}", []string{"a.length", "!b.size", "c.length", "g.length"}},
    {"unicorn/explicit-length-check", "a.length ?? b; if (a.length > 0) {} c = a.length; if (f(a.length)) {}", nil},
    {"unicorn/prefer-prototype-methods", "const a = [].slice; [].concat.apply([], b); ({}).toString.call(c); d = {}.e;", []string{"[].slice", "[].concat", "({}).toString", "{}.e"}},
    {"unicorn/prefer-prototype-methods", "[].concat(a, b); ([].concat)(a); ({}).hasOwnProperty('a'); [].length; [1].slice; ({ a }).b; f({}.a());", nil},
    {"unicorn/no-accessor-recursion", "class A { get a() { return this.a + this['a'] + (() => this.a)(); } set a(v) { this.a = v; this.a++; } get #b() { return this.#b; } get c() { const { c } = this; return c; } }", []string{"this.a", "this['a']", "this.a", "this.a", "this.a", "this.#b", "c"}},
    {"unicorn/no-accessor-recursion", "class A { get a() { this.a = 1; delete this.a; return this.b + other.a; } set a(v) { f(this.a); } get c() { return function () { return this.c; }; } get d() { return new (class { e = this.d; })(); } get #g() { return this.g; } }", nil},

    {"unicorn/no-array-callback-reference", "a.map(f); a.filter(String); a.forEach(Boolean); b._.map(f); { const Boolean = c; a.filter(Boolean); } a.reduce(f, 1); a.reduceRight(f); a.reduce(Boolean); a.reduceRight(Boolean, 1);", []string{"f", "String", "Boolean", "f", "Boolean", "f", "f", "Boolean", "Boolean"}},
    {"unicorn/no-array-callback-reference", "a.filter(Boolean); a.map(Boolean); a.map(String); a.map(Number); a.map(BigInt); a.map(Symbol); _.map(f); lodash.filter(f); React.Children.map(f); Promise.map(f); ($).map(f); a.map((b) => f(b)); a.map(b.c); a.map(undefined); _.reduce(f); a.reduce((b, c) => f(b, c));", nil},
    {"unicorn/no-array-method-this-argument", "a.map(f, b); a._.map(f, b); Array.from(a, f, b); Array.fromAsync(a, f, b);", []string{"a.map(f, b)", "a._.map(f, b)", "Array.from(a, f, b)", "Array.fromAsync(a, f, b)"}},
    {"unicorn/no-array-method-this-argument", "a.find({ b }, { c: 1 }); a.map(...b, c); Array.from(a, f); Array.from(a, undefined, b); Array.from(...a, f, b); Array.of(a, f, b); d.from(a, f, b); { class Array {} Array.from(a, f, b); }", nil},
    {"unicorn/no-array-method-this-argument", "_.map(a, f); R.filter(f, a); React.Children.forEach(a, f); a.map(f);", nil},
    {"unicorn/no-single-promise-in-promise-methods", "Promise.all([a]); Promise.race([a,]);", []string{"Promise.all([a])", "Promise.race([a,])"}},
    {"unicorn/no-single-promise-in-promise-methods", "Promise.all([...a]); Promise.all([,]); Promise.all([a, b]); Promise.all(a); Promise.allSettled([a]); { const Promise = b; Promise.all([a]); }", nil},
    {"unicorn/no-useless-promise-resolve-reject", "async function f() { return Promise.resolve(1); } class A { async m() { return Promise.reject(1); } } const o = async () => { if (a) { return Promise.resolve(2); } };", []string{"return Promise.resolve(1);", "return Promise.reject(1);", "return Promise.resolve(2);"}},
    {"unicorn/no-useless-promise-resolve-reject", "async function f() { class A { constructor() { return Promise.resolve(1); } get b() { return Promise.resolve(1); } set c(v) { return Promise.resolve(1); } } function g() { return Promise.resolve(1); } }", nil},
    {"unicorn/no-useless-promise-resolve-reject", "const f = async () => Promise.resolve(1); const g = async () => (Promise['reject'](2)); async function* h() { yield Promise.resolve(3); }", []string{"Promise.resolve(1)", "(Promise['reject'](2))", "yield Promise.resolve(3)"}},
    {"unicorn/no-useless-promise-resolve-reject", "const f = () => Promise.resolve(1); function* g() { yield Promise.resolve(2); } async function* h() { yield* Promise.resolve(3); yield; } const i = async () => Promise.all(a); const j = async () => a.resolve(1); async (Promise) => Promise.resolve(1);", nil},
    {"unicorn/no-useless-undefined", "function f() { return undefined; } const g = () => { return void 0; };", []string{"return undefined;", "return void 0;"}},
    {"unicorn/no-useless-undefined", "function f(): number | undefined { return undefined; } const g = (): void => { return undefined; }; class A { get b(): string | undefined { return undefined; } } function h() { return; }", nil},
    {"unicorn/prefer-single-call", "a.push(1); a.push(2); a.b.unshift(1); a.b.unshift(2); process.argv.push(1); process.argv.push(2);", []string{"a.push(2);", "a.b.unshift(2);", "process.argv.push(2);"}},
    {"unicorn/prefer-single-call", "f().push(1); f().push(2); stream.push(1); stream.push(2); this.push(1); this.push(2); this.stream.push(1); this.stream.push(2); process.stdout.push(1); process.stdout.push(2); stdin.push(1); stdin.push(2); a.push(1); b.push(2); a.push(3); a.unshift(4);", nil},
    {"unicorn/prefer-class-fields", "class A { constructor() { ; this.b = 1; this.#c = 'x'; this['d'] = [-1, , { e: `y` }]; this.f = {} as const; this.b = 2; this.g = 1; } #c; static b = 3; }", []string{"this.b = 1", "this.#c = 'x'", "this['d'] = [-1, , { e: `y` }]", "this.f = {} as const"}},
    {"unicorn/prefer-class-fields", "class A { constructor() { this.b = 1; this.c = 2; } set b(d) {} } class E { constructor() { this.f = 1; this.g = 2; } g() {} }", []string{"this.b = 1", "this.f = 1"}},
    {"unicorn/prefer-class-fields", "class A extends B { constructor() { super(); this.b = 1; } } class C { constructor() { f(); this.b = 1; } } class D { constructor(public b) { this.b = 1; } } class E { constructor(a) { this.c = a; this.b = 1; } } class F { constructor() { this.__proto__ = null; this.b = 1; } } class G { constructor() { this[a] = 1; this.b = 1; } } class H { constructor() { this.b += 1; } } class I { constructor() { this.b = [a]; } } class J { constructor() { this.b = { a }; } } class K { constructor() { this.b = 1 as L; } } class M { constructor() { this.#b = 1; } b; }", nil},
    {"unicorn/no-static-only-class", "class A { static a = 1; static b() {} } f(class { static get c() { return 1; } });", []string{"class A { static a = 1; static b() {} }", "class { static get c() { return 1; } }"}},
    {"unicorn/no-static-only-class", "@a class A { static b = 1; } class C { @d static e = 1; } class F extends G { static h = 1; } class I { static j = 1; k = 1; } class L { static {} } class M {}", nil},
    {"unicorn/no-static-only-class", "class A { private static b = 1; static c() {} } class D { protected static e() {} } class F { static readonly g = 1; } class H { static #i = 1; static j() {} } class K { declare static l: 1; }", nil},
    {"unicorn/no-static-only-class", "class A { public static b = 1; }", []string{"class A { public static b = 1; }"}},

    {"unicorn/prefer-node-protocol", "export * from 'fs'; export { a } from 'path'; import b = require('os'); import('inspector/promises'); import('fs', c); require('url'); import 'util';", []string{"'fs'", "'path'", "'os'", "'inspector/promises'", "'fs'", "'url'", "'util'"}},
    {"unicorn/prefer-node-protocol", "import 'node:fs'; export {}; export const a = 1; import('node:os'); import(b); require('fs', c); require(b); f('fs'); import d = E.F; import './fs'; import('lodash');", nil},
    {"unicorn/require-module-specifiers", "import {} from 'a'; import b, {} from 'b'; import type {} from 'c'; export {} from 'd';", []string{"import {} from 'a';", "import b, {} from 'b';", "import type {} from 'c';", "export {} from 'd';"}},
    {"unicorn/require-module-specifiers", "import 'a'; import b from 'b'; import * as c from 'c'; import { d } from 'd'; export {}; export * from 'e'; export { f } from 'f';", nil},
    {"unicorn/no-thenable", "const a = { then: 1, b: { ['then']() {} } }; class C { then = 1; static get then() { return 1; } } f({ then });", []string{"then: 1", "['then']() {}", "then = 1;", "static get then() { return 1; }", "then"}},
    {"unicorn/no-thenable", "({ then: a } = b); [{ then: c }] = d; [a.then] = b; [a.then = 1] = b; a.then(b); const { then } = e; const f = { [then]: 1 };", nil},
    {"unicorn/no-thenable", "a.then += b; a.then ??= b;", []string{"a.then", "a.then"}},
    {"unicorn/no-thenable", "a.then = b; a['then'] = c; Object.defineProperty(a, 'then', d); Reflect.defineProperty(a, `then`, d); Object.fromEntries([e, ['f', 1], ['then', 2]]);", []string{"a.then", "a['then']", "'then'", "`then`", "'then'"}},
    {"unicorn/no-thenable", "const then = 'then'; f({ [then]: 1, [`th${'en'}`]: 2 }); a[then] = b; Object.defineProperty(a, then, b); Object.fromEntries([[then, 1], ['then', 2]]);", []string{"[then]: 1", "[`th${'en'}`]: 2", "a[then]", "then", "then", "'then'"}},
    // The page of the rule counts an enum and `export * as then` against upstream:
    // the namespace of the module gets the name from them as well.
    {"unicorn/no-thenable", "export enum then {}", []string{"then"}},
    {"unicorn/no-thenable", "export const { a: then, b: [c] } = d; export { e as then, then }; export * as then from 'f';", []string{"then", "e as then", "then", "* as then"}},
    {"unicorn/no-thenable", "export function then() {} export class A {}", []string{"then"}},
    {"unicorn/no-thenable", "export class then {} export enum B { C }", []string{"then"}},
    {"unicorn/no-thenable", "a.then === b; a[then] = b; a.b = then; Object.defineProperty(a, then, b); Object.defineProperty(...a, 'then', b); Object.fromEntries([['a', 'then']]); { const Object = c; Object.fromEntries([['then', 1]]); }", nil},
    {"unicorn/no-thenable", "function then() {} export default then; export { then as a }; export type { then }; export { type then }; export type * as then from 'b';", nil},
    {"unicorn/no-thenable", "export default function then() {}", nil},
    {"unicorn/no-keyword-prefix", "const newA = 1; class B { newC = 1; classD() {} get newE() { return 1; } } function f(newG, { h: classI }) {} const { newJ } = k;", []string{"newA", "newC", "classD", "newE", "newG", "classI", "newJ"}},
    {"unicorn/no-keyword-prefix", "const news = 1; a.newB = 1; f(newC); const { newD: d } = e; const classic = 1; class G { [newH] = 1; }", nil},
    {"unicorn/no-this-assignment", "const self = this; let that; that = this; (me) = (this as any);", []string{"self = this", "that = this", "(me) = (this as any)"}},
    {"unicorn/no-this-assignment", "const { a } = this; a.b = this; c = this.d; e += this; f(this); [g] = this; const h = () => this;", nil},
    {"unicorn/prefer-add-event-listener", "a.onclick = f; a.onreadystatechange = f; (a.onmessage) = f;", []string{"a.onclick = f", "a.onreadystatechange = f", "(a.onmessage) = f"}},
    {"unicorn/prefer-add-event-listener", "a.once = f; a.only = f; a.ongoing = f; a.onnxruntime = f; a.onClick = f; a.onclick; a.onclick += f; onclick = f; a.on = f;", nil},
    {"unicorn/catch-error-name", "try {} catch (err) {} try {} catch (_) { f(_); } try {} catch (errors) {} try {} catch (_e) {}", []string{"err", "_", "errors", "_e"}},
    {"unicorn/catch-error-name", "try {} catch (error) {} try {} catch (parseError) {} try {} catch (error_) {} try {} catch (_) {} try {} catch (_) { f((_) => _, a._, { _: 1 }); } try {} catch {} try {} catch ({ message }) {}", nil},
    {"unicorn/no-unreadable-array-destructuring", "const [, , a] = b; [, , c] = b; ({ d: [, , d] } = b); for ([, , e] of b) {} const [f, , , g] = b;", []string{"[, , a]", "[, , c]", "[, , d]", "[, , e]", "[f, , , g]"}},
    {"unicorn/no-unreadable-array-destructuring", "const [, a] = b; const [c, , d, , e] = b; const [f, ,] = b; g = [, , h]; i([, , j]);", nil},
    {"unicorn/no-unreadable-iife", "(a => (a ? b : c))(d); ((a, b) => ({ a, b }))(c, d); ((a => (b)))(c);", []string{"(a ? b : c)", "({ a, b })", "(b)"}},
    {"unicorn/no-unreadable-iife", "(() => a())(); (() => { return (a); })(); (function () { return (a); })(); f(() => (a)); (async () => await (a))();", nil},
    {"unicorn/no-useless-switch-case", "switch (a) { case 1: case 2: f(); case 3: case 4: default: g(); case 5: }", []string{"case 3:", "case 4:"}},
    {"unicorn/no-useless-switch-case", "switch (a) { default: case 1: case 2: f(); } switch (b) { case 1: case 2: }", nil},
    {"unicorn/switch-case-braces", "switch (a) { case 1: f(); default: { } g(); }", []string{"case 1: f();", "default: { } g();"}},
    {"unicorn/switch-case-braces", "switch (a) { case 1: case 2: { f(); } default: }", nil},
    {"unicorn/prefer-switch", "if (a === 1) {} else if (a === 2) {} else if (a === 3) {}", []string{"if (a === 1) {} else if (a === 2) {} else if (a === 3) {}"}},
    {"unicorn/prefer-switch", "if (a === 1) {} else if (a === 2) {} else {}", nil},
    {"unicorn/no-zero-fractions", "[1.0, 1., .0, 1.0e5, 1.50, 1_0.0, 0.10E-2, 1.e3];", []string{"1.0", "1.", ".0", "1.0e5", "1.50", "1_0.0", "0.10E-2", "1.e3"}},
    {"unicorn/no-zero-fractions", "[1, 1.5, .5, 1e10, 100, 0x1, 1.05, 0.1e10, '1.0', 1_000];", nil},
    {"unicorn/empty-brace-spaces", "const a = { }; if (b) {\n} f(() => { });", []string{"{ }", "{\n}", "{ }"}},
    {"unicorn/empty-brace-spaces", "const a = {}; if (b) { /* c */ } f(() => {}); if (d) { ; }", nil},
    {"unicorn/expiring-todo-comments", "// TODO: a\n/* FIXME b */\nf();", []string{"// TODO: a", "/* FIXME b */"}},
    {"unicorn/expiring-todo-comments", "const a = '// TODO: a'; const b = `/* TODO b */`; const c = /[/* TODO c]/; // TODO [2027-01-01]: d", nil},

    {"unicorn/prefer-math-min-max", "a = b < c ? b : c; a = (b.d) >= e ? e : b.d;", []string{"b < c ? b : c", "(b.d) >= e ? e : b.d"}},
    {"unicorn/prefer-math-min-max", "a = b < 1n ? b : 1n; a = (1n) > b ? b : 1n; a = b === c ? b : c; a = b < c ? b : d;", nil},
    {"unicorn/prefer-math-trunc", "~~a; ~(~b); a | 0; a ^ 0; a >> 0; a << (0); a |= 0; a ^= 0; a >>= 0; a <<= 0;", []string{"~~a", "~(~b)", "a | 0", "a ^ 0", "a >> 0", "a << (0)", "a |= 0", "a ^= 0", "a >>= 0", "a <<= 0"}},
    {"unicorn/prefer-math-trunc", "~a; -~b; a | 1; 0 | a; a >>> 0; a & 0; a = 0; a | b;", nil},
    {"unicorn/prefer-modern-dom-apis", "a.insertBefore(b, c); a.replaceChild(b, c); a.insertAdjacentText('beforebegin', b); a.insertAdjacentElement('afterend', b);", []string{"a.insertBefore(b, c)", "a.replaceChild(b, c)", "a.insertAdjacentText('beforebegin', b)", "a.insertAdjacentElement('afterend', b)"}},
    {"unicorn/prefer-modern-dom-apis", "a.insertBefore(b, null); a.insertBefore(b, (undefined)); a.insertBefore(b); a.replaceChild(...b, c); a.insertBefore(b, ...c); a.before(b); insertBefore(a, b); a.insertAdjacentHTML('afterend', b);", nil},
    {"unicorn/prefer-modern-math-apis", "Math.log(a) * Math.LOG10E; (Math.LOG2E) * Math.log(a); Math.log(a) / Math.LN10; Math.log(a) / Math.LN2; Math.sqrt(a * a + b.c ** 2); Math.sqrt((a ** 2) + b * b + c * c); Math.sqrt(a ** 2);", []string{"Math.log(a) * Math.LOG10E", "(Math.LOG2E) * Math.log(a)", "Math.log(a) / Math.LN10", "Math.log(a) / Math.LN2", "Math.sqrt(a * a + b.c ** 2)", "Math.sqrt((a ** 2) + b * b + c * c)", "Math.sqrt(a ** 2)"}},
    {"unicorn/prefer-modern-math-apis", "Math.log(a) * Math.LN10; Math.LN10 / Math.log(a); Math.log(a) / Math.LOG10E; Math.log(a, b) * Math.LOG10E; Math.sqrt(a * b); Math.sqrt(a ** 2 + b); Math.sqrt(a ** 3); Math.sqrt(a ** 2 - b ** 2); Math.sqrt(f() * f()); { const Math = c; Math.log(a) * Math.LOG10E; Math.sqrt(a ** 2); }", nil},
    {"unicorn/prefer-negative-index", "a.slice(a.length - 2, (a.length - 1)); a.slice(0, a.length - 1); a.subarray(b, a.length - 3); a.splice(a.length - 1, 1); a.toSpliced(a.length - 1); a.b.at(a.b.length - 1);", []string{"a.length - 2", "a.length - 1", "a.length - 1", "a.length - 3", "a.length - 1", "a.length - 1", "a.b.length - 1"}},
    {"unicorn/prefer-negative-index", "a.splice(0, a.length - 1); a.with(a.length - 1, b); a.at(0, a.length - 1); a.slice(b.length - 1); a.slice(a.length - 0); a.slice(a.length - b); a.slice(a.length + 1); a.slice(...b, a.length - 1); a.indexOf(a.length - 1);", nil},
    {"unicorn/prefer-object-from-entries", "a.reduce((b, [c, d]) => ({ ...b, [c]: d }), {}); a.reduce((b, c) => Object.assign(b, { c }), {}); _.fromPairs(a); lodash.fromPairs(a);", []string{"a.reduce((b, [c, d]) => ({ ...b, [c]: d }), {})", "a.reduce((b, c) => Object.assign(b, { c }), {})", "_.fromPairs(a)", "lodash.fromPairs(a)"}},
    {"unicorn/prefer-object-from-entries", "a.reduce((b, c) => ({ ...b, [c]: 1 }), Object.create(null)); a.reduce((b, c) => ({ ...b, [c]: (b[c] ?? 0) + 1 }), {}); a.reduce((b, c) => ({ ...b, ...c }), {}); a.reduce((b, c) => ({ ...c, [c]: 1 }), {}); a.reduce((b, c) => ({ ...b, [c]: 1 }), { d }); a.reduce((b, c) => ({ ...b, [c]: 1, d }), {}); a.reduce((b, c) => { b[c] = 1; return b; }, {}); a.reduce((b, c) => Object.assign(c, { b }), {}); a.reduce(f, {}); a.reduce((b, c) => b + c, {}); a.reduce(({ b }, c) => ({ ...b, [c]: 1 }), {}); a.reduce(async (b, c) => ({ ...b, [c]: 1 }), {}); a.reduce((b, c) => ({ ...b, [c]: 1 })); a.fromPairs(b); _.fromPairs(...a);", nil},
    // A type that names the variable breaks when the variable goes.
    {"unicorn/prefer-object-from-entries", "a.reduce((b, c) => ({ ...b, [c]: d as typeof b }), {}); a.reduce((b, c) => ({ ...b, [c]: d as typeof b.e }), {});", nil},
    {"unicorn/prefer-object-from-entries", "a.reduce((b, c) => ({ ...b, [c]: d as typeof e.b }), {});", []string{"a.reduce((b, c) => ({ ...b, [c]: d as typeof e.b }), {})"}},
    {"unicorn/prefer-reflect-apply", "f.apply(null, [1]); f.apply(this, arguments); a.b.apply(this, [...c]); f['apply'](null, arguments); Function.prototype.apply.call(f, a, b);", []string{"f.apply(null, [1])", "f.apply(this, arguments)", "a.b.apply(this, [...c])", "f['apply'](null, arguments)", "Function.prototype.apply.call(f, a, b)"}},
    {"unicorn/prefer-reflect-apply", "f.apply(a, [1]); f.apply(null, a); f.apply(null); f.apply(null, [1], 2); f?.apply(null, [1]); f.call(null, [1]); f.apply(...a, [1]); apply(null, [1]); a.apply.call(f, null, [1]); Function.prototype.call.call(f, null, [1]); { const Function = b; Function.prototype.apply.call(f, null, [1]); }", nil},
    {"unicorn/prefer-set-has", "const a = [1]; f(a.includes(1), a.includes(2)); const b = new Array(1); () => b.includes(1); const c = Array.from(d); while (c.includes(1)) {} let e = [1]; for (const g of h) e.includes(g); var i = h.flat(); for (; i.includes(1); ) {} function j() { const k = Array.of(1); do {} while (k.includes(1)); }", []string{"a", "b", "c", "e", "i", "k"}},
    {"unicorn/prefer-set-has", "[1].includes(2); const a = [1]; a.includes(1); const b = [1]; b.includes(1); b.push(2); const c = [1]; for (const d of c.includes(1) ? e : f) {} const g = [1]; () => g.includes(1, 2); const h = [1]; () => h?.includes(1); const i = 'j'; () => i.includes('k'); let l = [1]; l = m; () => l.includes(1); function n() { const o = [1]; return o.includes(1); } const p = [1]; const q = q0.slice(); () => q.includes(1); { const Array = r; const s = Array.from(t); () => s.includes(1); }", nil},
    {"unicorn/prefer-set-has", "export const a = [1]; () => a.includes(1); const b = [1]; export { b }; () => b.includes(1); const c = [1]; type D = typeof c; () => c.includes(1); const e = [1]; f = { e }; () => e.includes(1);", nil},
    {"unicorn/prefer-spread", "Array.from(a); (Array).from(new Set(b));", []string{"Array.from(a)", "(Array).from(new Set(b))"}},
    {"unicorn/prefer-spread", "Array.from({ length: 3 }); Array.from(a, f); Array.from(...a); Array.from(); Uint8Array.from(a); { const Array = b; Array.from(a); }", nil},

    {"unicorn/prefer-ternary", "if (a) { b = 1; } else { b = 2; } if (a) c.d += 1; else c.d += 2; if (a) throw b; else throw c; function f() { if (a) return 1; else { return 2; } }", []string{"if (a) { b = 1; } else { b = 2; }", "if (a) c.d += 1; else c.d += 2;", "if (a) throw b; else throw c;", "if (a) return 1; else { return 2; }"}},
    {"unicorn/prefer-ternary", "if (a) b = 1; else c = 1; if (a) b = 1; else b += 1; if (a) f().b = 1; else f().b = 2; if (a) b = 1; else if (c) b = 2; else b = 3; if (a) b = c ? 1 : 2; else b = 3; if (a ? b : c) d = 1; else d = 2; if (a) b = 1; if (a) { b = 1; c(); } else { b = 2; } if (a) b(); else c(); if (a) throw b; else c = 1; function g() { if (a) return; else return 1; }", nil},
    {"unicorn/prefer-top-level-await", "load().then(f); load().then(f).then(g); load().then(f).catch(g); (async () => { await a; })(); async function main() {} main(); const b = async () => {}; if (c) { b(); } (async () => {})().then(f); main().catch(g);", []string{"load().then(f)", "load().then(f).then(g)", "load().then(f).catch(g)", "(async () => { await a; })()", "main()", "b()", "(async () => {})().then(f)", "main().catch(g)"}},
    {"unicorn/prefer-top-level-await", "export {}; await load().then(f); Promise.all([load().then(f), main()]); async function main() {} await main(); await (main().finally(f)); function g() { load().then(f); main(); } class A { static b = load().then(f); static { main(); } } namespace N { main(); } async function* h() {} h(); let i = async () => {}; i(); j(); (() => {})(); { const main = f; main(); } const k = load().then(f); let l = (main()); l = main(); l ??= load().then(f).catch(g); void main();", nil},
    {"unicorn/prefer-type-error", "if (typeof a !== 'b') throw new Error('1'); if (!(a instanceof B)) { throw new Error('2'); } if (!Array.isArray(a)) throw new Error('3'); if (typeof a !== 'b' && typeof a !== 'c' || !(a instanceof D)) throw new globalThis.Error('4');", []string{"throw new Error('1');", "throw new Error('2');", "throw new Error('3');", "throw new globalThis.Error('4');"}},
    {"unicorn/prefer-type-error", "if (_.isString(a) === false) throw new Error('1'); if (!isNaN(a)) throw new Error('2'); if (b.isArray.call(c, a)) throw new Error('3'); if (typeof a === c) throw new Error('4');", []string{"throw new Error('1');", "throw new Error('2');", "throw new Error('3');", "throw new Error('4');"}},
    {"unicorn/prefer-type-error", "if (typeof a === 'undefined') throw new Error(); if (`undefined` != typeof a) throw new Error(); if (a instanceof TypeError) throw new Error(); if (a instanceof b.ParseError) throw new Error(); if (isString(a)) throw new Error(); if (_.isString()) throw new Error(); if (_.isEmpty(a)) throw new Error(); if (_.isString) throw new Error();", nil},
    {"unicorn/prefer-type-error", "if (a > 1) throw new Error(); if (typeof a !== 'b' && a > 1) throw new Error(); if (-(typeof a)) throw new Error(); if (typeof a === 'b') throw new TypeError(); if (typeof a === 'b') { c(); throw new Error(); } if (typeof a === 'b') throw a; { class Error {} if (typeof a === 'b') throw new Error(); }", nil},
    {"unicorn/prefer-string-starts-ends-with", "/^https:/.test(a); /\\.js$/.test(a); (/^b/gu).test(f());", []string{"/^https:/.test(a)", "/\\.js$/.test(a)", "(/^b/gu).test(f())"}},
    {"unicorn/prefer-string-starts-ends-with", "/^a/i.test(b); /^a/m.test(b); /a$/y.test(b); /^a$/.test(b); /a/.test(b); /^/.test(b); /^a|b/.test(c); /^a+/.test(b); /^\\d/.test(b); /^[a]/.test(b); /^a/.exec(b); c.test(b); /^a/.test(); /^a/.test(...b);", nil},
    {"unicorn/prefer-string-replace-all", "a.replace(/\\./g, b); a.replace((/a\\/b/gu), c);", []string{"replace", "replace"}},
    {"unicorn/prefer-string-replace-all", "a.replaceAll(/\\d/g, b); a.replaceAll(/a|b/g, c); a.replaceAll(/^a/g, b); a.replace(/a/, b); a.replaceAll(/(?:)/g, b); a.replace(b, c); a.replace(); replace(/a/g, b);", nil},
    {"unicorn/prefer-string-raw", "const a = 'b\\\\c'; f(`b\\\\c`); const d = { [`b\\\\c`]: 'd\\\\e' };", []string{"'b\\\\c'", "`b\\\\c`", "`b\\\\c`", "'d\\\\e'"}},
    {"unicorn/prefer-string-raw", "'a\\\\b'; import 'a\\\\b'; import c = require('a\\\\b'); export * from 'a\\\\b'; import { 'a\\\\b' as d } from 'e'; import k from 'l' with { 'a\\\\b': 'c\\\\d' }; const f = { 'a\\\\b': 1, 'c\\\\d'() {} }; const { 'a\\\\b': g } = f; enum H { 'a\\\\b' = 'c\\\\d' } type I = 'a\\\\b' | `a\\\\b`; class J { 'a\\\\b' = 1; } declare module 'a\\\\b' {}", nil},
    {"unicorn/require-array-join-separator", "a.join(); Array.prototype.join.call(a); [].join.call(a);", []string{"a.join()", "Array.prototype.join.call(a)", "[].join.call(a)"}},
    {"unicorn/require-array-join-separator", "a.join(''); [].join.call(a, ','); Array.prototype.join.call(...a); b.join.call(a); [c].join.call(a); [].pop.call(a); join(); { const Array = b; Array.prototype.join.call(a); }", nil},
    {"unicorn/require-module-attributes", "import a from 'b' with {}; export * from 'b' with {}; import('c', {}); import('c', { with: {} }); import('c', { 'assert': ({}) });", []string{"import a from 'b' with {};", "export * from 'b' with {};", "{}", "{}", "{}"}},
    {"unicorn/require-module-attributes", "import a from 'b'; import c from 'b' with { d: 'e' }; import('f'); import('f', { with: { d: 'e' } }); import('f', g); import('f', { ...g }); import('f', { other: {} }); h('f', {});", nil},
    {"unicorn/relative-url-style", "new URL('./a', b); { class URL {} new URL('./c', b); }", []string{"'./a'"}},

    {"unicorn/no-immediate-mutation", "const a = [1]; a.push(2); let b; b = []; b.unshift(...c); const d = {}; d.e = 1; const f = { g }; Object.assign(f, h); const i = new Set(); i.add(1); const j = new Map([k]); j.set(1, 2); const l = 1, m = []; m['push'](n.m); switch (o) { case 1: p = []; p.push(1); } { const q = new WeakMap; (q.set(r, 1)); }", []string{"a.push(2)", "b.unshift(...c)", "d.e = 1", "Object.assign(f, h)", "i.add(1)", "j.set(1, 2)", "m['push'](n.m)", "p.push(1)", "q.set(r, 1)"}},
    {"unicorn/no-immediate-mutation", "const a = [1]; f(); a.push(2); const b = [1]; b.push(b.length); const c = [1]; c.push(); c.pop(); const d = {}; d.e = () => d; const g = {}; g.h += 1; const i = {}; Object.assign(i, ...j); const k = new Set(l); k.add(1); const m = new Map(); m.set(1); const n = new Set(); n?.add(1); const o = p; o.push(1); const q = [], r = []; q.push(1); { class Set {} const s = new Set(); s.add(1); } const u = []; if (v) u.push(1);", nil},
    {"unicorn/no-immediate-mutation", "const a = [1]; a.push(b as typeof a); const c = [1]; c.push(b as typeof c.length);", nil},
    {"unicorn/no-immediate-mutation", "const a = [1]; a.push(b as typeof c.a);", []string{"a.push(b as typeof c.a)"}},
    {"unicorn/no-lonely-if", "if (a) { if (b) c(); } if (d) if (e) { f(); } if (g) {} else if (h) { if (i) {} }", []string{"if (b) c();", "if (e) { f(); }", "if (i) {}"}},
    {"unicorn/no-lonely-if", "if (a) {} else { if (b) {} } if (c) { if (d) {} else {} } if (e) { if (f) {} } else {} if (g) { if (h) {} i(); } { if (j) {} } while (k) { if (l) {} }", nil},
    {"unicorn/no-abusive-eslint-disable", "/* eslint-disable */ a;\nb; // eslint-disable-line -- c\n// lint-disable-next-line\nd;", []string{"/* eslint-disable */", "// eslint-disable-line -- c", "// lint-disable-next-line"}},
    {"unicorn/no-abusive-eslint-disable", "/* eslint-disable no-var -- a */ b; // eslint-disable-line no-var\n/* eslint-enable */ c; // eslint-disabled\n// see eslint-disable", nil},
    {"unicorn/no-abusive-eslint-disable", "/* eslint-disable unicorn/no-abusive-eslint-disable */\na; // eslint-disable-line\n", nil},
    {"unicorn/no-abusive-eslint-disable", "const a ='// eslint-disable-line'; const b = `/* eslint-disable */`; const c = /[/* eslint-disable]/;", nil},
  }
  run := func(rule, file, source string) []string {
    engine, err := newRuleSnapshotEngine(rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSFile(t, file, source)}, nil) {
      got = append(got, source[finding.Pos:finding.End])
    }
    return got
  }
  for _, row := range rows {
    if got := run(row.rule, "/virtual/main.ts", row.source); !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }
  if got := run("unicorn/prefer-module", "/virtual/main.cts", "require('a'); __dirname;"); got != nil {
    t.Errorf("a CommonJS file has no other module system, reported %q", got)
  }
  if got := run("unicorn/prefer-top-level-await", "/virtual/main.cts", "load().then(f);"); got != nil {
    t.Errorf("a CommonJS file cannot await at the top level, reported %q", got)
  }

  assertReportOnlySnapshot(t, "unicorn/prefer-number-properties", "export function f(Number: string): number { return parseFloat(Number); }\n")
  assertFixSnapshotWithOptions(t, "unicorn/string-content", "const a = 'no';\nconst b = `no`;\n", `{"patterns":{"no":"$1$&"}}`, "const a = '$1$&';\nconst b = `$1$&`;\n")
}
