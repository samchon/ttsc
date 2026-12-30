package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTypeSyntaxRulesReportOnlyWhatTheSyntaxDecides verifies the TypeScript
// rules that ask no checker report each documented form and stay silent where
// their advice would change or break the code.
//
// These rules advise to delete an annotation, to change an import or to replace
// a declaration. A finding on a form that needs what the rule wants to remove
// leads its reader into an error.
//
//  1. Run each rule on the forms it must report and on their nearest twins.
//  2. Require the exact text of every finding, in order.
//  3. Apply the fixes that delete one of two assertions, hoist `type` or name a primitive.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings, and the fixer applies the edits.
// @evidence contracts/testing.md#independent-expectations The meaning of each authored form in TypeScript decides its row, as the upstream rules document it.
// @evidence contracts/testing.md#distinguishing-cases Each reported form stands beside a silent one that differs in one modifier, scope, use or operator.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestTypeSyntaxRulesReportOnlyWhatTheSyntaxDecides(t *testing.T) {
  for _, row := range []struct {
    rule, source string
    want         []string
  }{
    {"typescript/no-empty-interface", "interface A {} interface B extends A {}", []string{"interface A {}", "interface B extends A {}"}},
    {"typescript/no-empty-interface", "interface A extends B, C {} interface D { a: 1 }", nil},

    {"typescript/no-inferrable-types", "let a: string = 'a', b: string = `b${c}`, d: string = (String(e)); let f: number = +1, g: number = -(Infinity), h: number = NaN, i: number = Number(e);", []string{"string", "string", "string", "number", "number", "number", "number"}},
    {"typescript/no-inferrable-types", "let a: boolean = !b, c: boolean = Boolean(b), d: boolean = true; let e: bigint = -1n, f: bigint = BigInt(1), g: null = null, h: undefined = undefined, i: undefined = void 0; function j(k: number = 1) {} class L { m: number = 1; }", []string{"boolean", "boolean", "boolean", "bigint", "bigint", "null", "undefined", "undefined", "number", "number"}},
    {"typescript/no-inferrable-types", "let a: any = 1, b: string = c, d: number = -e, f: boolean = -1, g: bigint = 1, h: number | string = 1, i: 1 = 1; class J { readonly k: number = 1; l?: number = 1; }", nil},
    {"typescript/no-inferrable-types", "function m(String, Infinity) { let n: string = String(o), p: number = Infinity; }", nil},
    {"typescript/no-inferrable-types", "let a: RegExp = /a/, b: RegExp = RegExp('b'), c: RegExp = new RegExp('c'), d: symbol = Symbol('d');", []string{"RegExp", "RegExp", "RegExp", "symbol"}},
    {"typescript/no-inferrable-types", "let a: RegExp = b, c: RegExp = new D(), e: symbol = f, g: symbol = Symbol.iterator, h: unknown = /h/; { interface RegExp {} let i: RegExp = /i/; } function j(Symbol, RegExp) { let k: symbol = Symbol('k'), l: RegExp = new RegExp('l'); }", nil},

    {"typescript/no-namespace", "namespace A.B { } module C {}", []string{"namespace A.B { }", "module C {}"}},
    {"typescript/no-namespace", "declare module 'a' {} declare global {}", nil},
    {"typescript/prefer-namespace-keyword", "module A.B {}", []string{"module A.B {}"}},
    {"typescript/prefer-namespace-keyword", "namespace A.B {} declare module 'a' {}", nil},

    {"typescript/no-this-alias", "const a = this; let b; b = this; ({ c } = this); [d] = (this); const { e } = this;", []string{"a = this", "b = this", "{ c } = this", "[d] = (this)", "{ e } = this"}},
    {"typescript/no-this-alias", "a.b = this; a[b] = this; this.a = b; b += this; const c = this.d; f(this);", nil},

    {"typescript/no-require-imports", "const a = require('a'); import b = require('b'); (require)('c'); require?.('d');", []string{"require('a')", "import b = require('b');", "(require)('c')", "require?.('d')"}},
    {"typescript/no-require-imports", "import c = a.b; f(require); a.require('b'); require.resolve('a');", nil},
    {"typescript/no-require-imports", "import { createRequire } from 'module'; const require = createRequire(a); require('b');", nil},

    {"typescript/no-confusing-non-null-assertion", "a! == b; a! === b; a! = b; a! in b; a! instanceof b; a + b! == c;", []string{"a! == b", "a! === b", "a! = b", "a! in b", "a! instanceof b", "a + b! == c"}},
    {"typescript/no-confusing-non-null-assertion", "a! != b; a! !== b; (a!) == b; a == b!; a! + b; a!.b == c; a! < b; '!' == b;", nil},

    {"typescript/no-duplicate-enum-values", "enum A { B = 1, C = (1), D = -1, E = -(1), F = 'a', G = `a`, H = +1 }", []string{"C = (1)", "E = -(1)", "G = `a`", "H = +1"}},
    {"typescript/no-duplicate-enum-values", "enum A { B = 1, C = -1, D = '1', E = f(), F = f(), G, H = -'1', I = '-1' }", nil},

    {"typescript/no-mixed-enums", "enum A { B = 'b', C = B + 'c', D = A.B, E = `e${f}`, G = 1 << 2, H = A['G'], I }", []string{"G = 1 << 2", "H = A['G']", "I"}},
    {"typescript/no-mixed-enums", "enum A { B, C = 'c' }", []string{"C = 'c'"}},
    {"typescript/no-mixed-enums", "enum A { B = f(), C = 'c', D = g.h, E = B } enum F { G = 1, H = -G, I = G + 1, J = G | 2 }", nil},
    {"typescript/no-mixed-enums", "enum A { B = 1 } enum A { C = 'c', D = 2 } enum A { E = 'e' }", []string{"C = 'c'", "E = 'e'"}},
    {"typescript/no-mixed-enums", "enum A { B = 1 } namespace N { enum A { C = 'c' } } enum D { E = 'e' }", nil},
    // Each scope merges its own declarations of the name.
    {"typescript/no-mixed-enums", "enum A { B = 1 } namespace N { enum A { C = 'c' } enum A { D = 1 } } enum A { E = 'e', F = 2 }", []string{"D = 1", "E = 'e'"}},

    {"typescript/no-extra-non-null-assertion", "a!!; (a!)!; a!?.b; a!?.[b]; a!?.(); (a!)?.b;", []string{"a!", "a!", "a!", "a!", "a!", "a!"}},
    {"typescript/no-extra-non-null-assertion", "a!; a!.b; a?.b!; b?.[a!]; f?.(a!);", nil},

    {"typescript/no-non-null-asserted-optional-chain", "a?.b!; (a?.b)!; (a?.b)!.c; a?.b!.c!; a?.()!; a?.[b]!;", []string{"a?.b!", "(a?.b)!", "(a?.b)!", "a?.b!.c!", "a?.()!", "a?.[b]!"}},
    {"typescript/no-non-null-asserted-optional-chain", "a?.b!.c; a?.b![c]; a?.b!(); a!; a.b!; f(a?.b)!; a[b?.c]!;", nil},

    {"typescript/no-misused-new", "interface A { constructor(): void; 'constructor'(): A; new (): A; }", []string{"constructor(): void;", "'constructor'(): A;", "new (): A;"}},
    {"typescript/no-misused-new", "type A = { constructor(): void; new (): A; }; class B { new(): B; }", []string{"constructor(): void;", "new(): B;"}},
    {"typescript/no-misused-new", "interface A { new (): B; new: () => A; } class B { new() { return this; } constructor() {} } class C { new(): C { return this; } new(a: 1): A; }", nil},

    {"typescript/no-unnecessary-parameter-property-assignment", "class A { constructor(private b, public c) { this.b = b; this['c'] = c; this.b = b; } }", []string{"this.b = b;", "this['c'] = c;"}},
    {"typescript/no-unnecessary-parameter-property-assignment", "class A { constructor(private b, c) { b = f(b); this.b = b; this.c = c; } } class B { constructor(private b) { this.b = f(); this.b = b; } } class C { constructor(private b) { this.b = this.b; this.b += b; } }", nil},
    {"typescript/no-unnecessary-parameter-property-assignment", "class A { constructor(private b, private c, private d, private e, private f) { this.b ??= b; this.c ||= c; this.d &&= d; if (g) { this.e = e; } try { h(); } catch { switch (g) { case 1: this.f = f; } } } }", []string{"this.b ??= b;", "this.c ||= c;", "this.d &&= d;", "this.e = e;", "this.f = f;"}},
    {"typescript/no-unnecessary-parameter-property-assignment", "class A { constructor(private b, private c, private d) { while (g()) { this.b = b; } h(() => { this.c = c; }); if (g) { this.d = 1; } this.d = d; } }", nil},
    // A write counts for the parameter it writes, not for its name.
    {"typescript/no-unnecessary-parameter-property-assignment", "class A { constructor(private b, private c) { this.b = b; c = f(); this.c = c; } } class D { constructor(private b, private c) { b = f(); this.b = b; this.c = c; } }", []string{"this.b = b;", "this.c = c;"}},

    {"prefer-for-of", "for (let i = 0; i < a.length; i++) { f(a[i]); } for (let i = 0; i < a.length; i += 1) f(a[i].b); for (let i = 0; i < a.b.length; i = i + 1) { f(a.b[i]); } for (let i = 0; i < a.length; ++i) {}", []string{"for (let i = 0; i < a.length; i++) { f(a[i]); }", "for (let i = 0; i < a.length; i += 1) f(a[i].b);", "for (let i = 0; i < a.b.length; i = i + 1) { f(a.b[i]); }", "for (let i = 0; i < a.length; ++i) {}"}},
    {"prefer-for-of", "for (let i = 0; i < a.length; (++(i))) { f(a[i]); } for (let i = 0; i < a.length; i = ((1) + i)) { f(a[i]); }", []string{"for (let i = 0; i < a.length; (++(i))) { f(a[i]); }", "for (let i = 0; i < a.length; i = ((1) + i)) { f(a[i]); }"}},
    {"prefer-for-of", "for (let i = 0; i < a.length; i++) { f(i); } for (let i = 0; i < a.length; i++) { a[i] = 1; } for (let i = 0; i < a.length; i++) { f(b[i]); } for (let i = 0; i < a.length; i += 2) { f(a[i]); } for (let i = 1; i < a.length; i++) { f(a[i]); } for (let i = 0; i; i++) { f(a[i]); }", nil},
    {"prefer-for-of", "for (var j = 0; j < a.length; j++) { f(a[j]); } f(j); for (let i = 0; i < a.length; i++) { f(a[i]); i++; }", nil},
    // Loops with one counter name are judged apart, nested ones too.
    {"prefer-for-of", "for (let i = 0; i < a.length; i++) { f(a[i]); for (let i = 0; i < b.length; i++) { f(b[i], i); } } let k = 0; for (let i = 0; i < c.length; i++) { i = k; f(c[i]); } for (let i = 0; i < d.length; i++) { k = d[i]; }", []string{"for (let i = 0; i < a.length; i++) { f(a[i]); for (let i = 0; i < b.length; i++) { f(b[i], i); } }", "for (let i = 0; i < d.length; i++) { k = d[i]; }"}},

    {"typescript/prefer-function-type", "interface A { (): void } interface B extends Function { (): void }", []string{"interface A { (): void }", "interface B extends Function { (): void }"}},
    {"typescript/prefer-function-type", "interface A { new (): B } type C = { new (): D };", []string{"interface A { new (): B }", "{ new (): D }"}},
    {"typescript/prefer-function-type", "interface A { (a: 1) } type B = { new (a: 1) };", nil},
    // The page of the rule accepts a merged interface against upstream: a type
    // alias cannot merge.
    {"typescript/prefer-function-type", "interface A { (): void; b: 1 } interface B extends C { (): void } interface D { (): void } class D {} interface E { (): void } interface E { f: 1 }", nil},
    {"typescript/prefer-function-type", "interface A { (): void } namespace N { interface A { new (): 1 } interface B { (): void } class B {} } interface C { (): 1 } interface C { d: 1 }", []string{"interface A { (): void }", "interface A { new (): 1 }"}},
    {"typescript/prefer-function-type", "function a(b: { (): number }) {} type C = { (): void } | 1;", []string{"{ (): number }", "{ (): void }"}},
    {"typescript/prefer-function-type", "type A = { (): void; b: 1 }; type C = { (): void; (d: 1): void }; type E = { f(): void }; type G = {};", nil},

    {"typescript/triple-slash-reference", "/// <reference path='./a' />\na;", []string{"./a"}},
    {"typescript/triple-slash-reference", "/// <reference types='b' />\na;", []string{"b"}},
    {"typescript/triple-slash-reference", "/// <reference lib='dom' />\na;", []string{"dom"}},
    {"typescript/triple-slash-reference", "// <reference path='./a' />\na;", nil},

    {"typescript/consistent-type-imports", "import A, { B } from 'a'; let b: A; type C = B;", []string{"import A, { B } from 'a';"}},
    {"typescript/consistent-type-imports", "import * as a from 'a'; let b: a.C;", []string{"import * as a from 'a';"}},
    {"typescript/consistent-type-imports", "import { A, type B } from 'a'; class C implements A {} let d: typeof A;", []string{"import { A, type B } from 'a';"}},
    // The member of a dotted type query is no use of the import.
    {"typescript/consistent-type-imports", "import { A } from 'a'; let b: typeof c.A; let d: A;", []string{"import { A } from 'a';"}},
    {"typescript/consistent-type-imports", "import { a } from 'a'; import { B } from 'b'; type C = { [a]: 1 }; interface D extends B {}", []string{"import { a } from 'a';", "import { B } from 'b';"}},
    {"typescript/consistent-type-imports", "import { A } from 'a'; import B from 'b'; import 'c'; import type { D } from 'd'; let e: D;", nil},
    {"typescript/consistent-type-imports", "import { A, B } from 'a'; let c: A; f(B);", []string{"import { A, B } from 'a';"}},
    {"typescript/consistent-type-imports", "import A, { type B } from 'a'; let c: B; f(A);", nil},
    {"typescript/consistent-type-imports", "import { A } from 'a'; let b: A; export { A };", nil},
    {"typescript/consistent-type-imports", "import * as a from 'a'; let b: a.C; import d = a.E;", nil},
    {"typescript/consistent-type-imports", "import { A } from 'a'; class B { @c() d: A; }", nil},
    {"typescript/consistent-type-imports", "import { A } from 'a'; @b class C { constructor(private d: A) {} }", nil},
    {"typescript/consistent-type-imports", "import { A } from 'a'; class B extends A { c: A; }", nil},
    // A parameter or a type parameter of the same name is not the import.
    {"typescript/consistent-type-imports", "import { A } from 'a'; let b: A; const c = (A: 1) => f(A);", []string{"import { A } from 'a';"}},
    {"typescript/consistent-type-imports", "import { A } from 'a'; type B<A> = A;", nil},
    // A nearer declaration hides only the names of its own meaning.
    {"typescript/consistent-type-imports", "import { A } from 'a'; function b() { const A = 1; let c: A.B, d: A; }", []string{"import { A } from 'a';"}},
    {"typescript/consistent-type-imports", "import { A } from 'a'; function b() { interface A {} let c: A.B; }", []string{"import { A } from 'a';"}},
    {"typescript/consistent-type-imports", "import { A } from 'a'; let b: A; namespace B { namespace A { type C = 1; } f(A); }", nil},
    {"typescript/consistent-type-imports", "import { A } from 'a'; let b: A; namespace B { namespace A { type C = 1; } let c: A.C; }", []string{"import { A } from 'a';"}},
    {"typescript/consistent-type-imports", "import { A } from 'a'; namespace B { class A {} namespace A { export type C = 1; } let c: A.C; }", nil},
    {"typescript/consistent-type-imports", "import { A } from 'a'; function b() { class A {} let c: A.C; }", []string{"import { A } from 'a';"}},
    {"typescript/consistent-type-imports", "import { A } from 'a'; function b() { enum A { C } let c: A.C = A.C; }", nil},
    {"typescript/consistent-type-imports", "import { A } from 'a'; function b() { const A = 1; interface C extends A {} }", []string{"import { A } from 'a';"}},
    {"typescript/consistent-type-imports", "import { A } from 'a'; let b: A; function c() { const A = 1; class D extends A {} }", []string{"import { A } from 'a';"}},
    // The body of a function declares nothing for its parameters.
    {"typescript/consistent-type-imports", "import { A } from 'a'; function b(c: A) { type A = 1; }", []string{"import { A } from 'a';"}},
    // An alias looks for a namespace, which a constant does not hide.
    {"typescript/consistent-type-imports", "import { A } from 'a'; let b: A; namespace C { const A = 1; export import d = A; }", nil},
    {"typescript/consistent-type-imports", "import { A } from 'a'; let b: A; namespace C { namespace A { export const c = 1; } export import d = A; }", []string{"import { A } from 'a';"}},
    // An alias of a member hides the import from the types that its scope reads.
    {"typescript/consistent-type-imports", "import { A } from 'a'; namespace B { import A = c.d; let e: A; }", nil},
    // A decorator and a computed name stand outside what they belong to, and
    // their types are no part of a signature.
    {"typescript/consistent-type-imports", "import { A } from 'a'; @b<A>() class C<A> {}", []string{"import { A } from 'a';"}},
    {"typescript/consistent-type-imports", "import { A } from 'a'; class B { @c<A>() d<A>() {} }", []string{"import { A } from 'a';"}},
    {"typescript/consistent-type-imports", "import { A } from 'a'; class B { c<A>(@d<A>() e) {} }", []string{"import { A } from 'a';"}},
    {"typescript/consistent-type-imports", "import { A } from 'a'; class B { @c [d<A>()]<A>() {} }", []string{"import { A } from 'a';"}},
    {"typescript/consistent-type-imports", "import { A } from 'a'; class B<A> { @c<A>() d; }", nil},
    {"typescript/consistent-type-imports", "import { A } from 'a'; class B { @c<A>() d(e: A) {} }", nil},
    {"typescript/consistent-type-imports", "import { A } from 'a'; let b: A; const c = (d: 1) => f(A);", nil},
    {"typescript/consistent-type-imports", "let a: import('b').C; type D = typeof import('d'); import('e');", []string{"import('b').C", "typeof import('d')"}},
    // A type import may not have attributes, so only a value beside it can keep them.
    {"typescript/consistent-type-imports", "import { A } from 'a' with { type: 'json' }; let b: A;", nil},
    {"typescript/consistent-type-imports", "import { A, b } from 'a' with { type: 'json' }; let c: A = b;", []string{"import { A, b } from 'a' with { type: 'json' };"}},

    {"typescript/no-import-type-side-effects", "import { type A } from 'a'; import { type B, type C as D } from 'b';", []string{"import { type A } from 'a';", "import { type B, type C as D } from 'b';"}},
    {"typescript/no-import-type-side-effects", "import { type A, B } from 'a'; import C, { type D } from 'c'; import E from 'e'; import * as F from 'f'; import {} from 'g'; import 'h'; import type { I } from 'i'; import { type as J } from 'j';", nil},

    {"typescript/no-empty-object-type", "type A = {}; let b: {} | null;", []string{"{}", "{}"}},
    {"typescript/no-empty-object-type", "type A<T> = T & {}; type B = { c: 1 };", nil},
    {"typescript/array-type", "let a: Array<B>; let c: ReadonlyArray<B>;", []string{"Array<B>", "ReadonlyArray<B>"}},
    {"typescript/array-type", "interface Array<T> {} let a: Array<B>; let c: d.ReadonlyArray<B>;", nil},
    {"typescript/array-type", "let a: Readonly<B[]>; let c: Readonly<(B[])>; let d: Readonly<Array<B>>;", []string{"Readonly<B[]>", "Readonly<(B[])>", "Array<B>"}},
    {"typescript/array-type", "let a: Readonly<B>; let c: Readonly<[B]>; let d: e.Readonly<B[]>; { type Readonly<T> = T; let f: Readonly<B[]>; }", nil},
    {"typescript/array-type", "interface A extends Array<B> {} class C implements ReadonlyArray<B> {} interface D extends E<Array<B>> {}", []string{"Array<B>"}},
    {"functional/prefer-readonly-type", "interface A extends Array<B> {} class C implements Map<B, B> {} interface D extends E<Set<B>> {}", []string{"Set<B>"}},
    {"functional/readonly-type", "interface A extends ReadonlyArray<B> {} interface D extends E<ReadonlyArray<B>> {}", []string{"ReadonlyArray<B>"}},
    {"typescript/consistent-indexed-object-style", "type A = { [b: string]: C };", []string{"{ [b: string]: C }"}},
    {"typescript/consistent-indexed-object-style", "type A = { [b: string]: A }; type B = C[]; type C = { [d: string]: B }; type E = { [f: string]: 1; g: 1 };", nil},
    {"typescript/consistent-indexed-object-style", "interface A { [b: string]: C } type D = { [e in string]: C };", []string{"interface A { [b: string]: C }", "{ [e in string]: C }"}},
    {"typescript/consistent-indexed-object-style", "interface A { [b: string]: A } interface C extends D { [b: string]: 1 } interface E { [b: string]: 1 } interface E { f: 1 } interface G { [b: string]: 1; h: 1 }", nil},
    {"typescript/consistent-indexed-object-style", "type A = { [b in string]: C<b> }; type D = { [b in string as E<b>]: 1 }; type F<T> = { [b in keyof T]: 1 }; type G = { [b in string]: G };", nil},
    // Only a type that names the key reads it, and an inner key of the same name
    // is another one.
    {"typescript/consistent-indexed-object-style", "type A = { [b in string]: { b: 1 } }; type C = { [b in string]: { [b in D]: b } };", []string{"{ [b in string]: { b: 1 } }", "{ [b in string]: { [b in D]: b } }"}},
    // An alias may lead back through several others.
    {"typescript/consistent-indexed-object-style", "type A = { [b: string]: C }; type C = D | 1; type D = { e: A }; type F = { [b: string]: G }; type G = H; type H = 1;", []string{"{ [b: string]: G }"}},
    {"typescript/consistent-type-definitions", "type A = { b: 1 }; type C = ({ d: 1 });", []string{"type A = { b: 1 };", "type C = ({ d: 1 });"}},
    {"typescript/consistent-type-definitions", "type A = { b: 1 } | null; type C = { [d in E]: 1 }; interface F { g: 1 }", nil},
    {"typescript/ban-tslint-comment", "// tslint:disable-next-line\n/* tslint:enable */ a;", []string{"// tslint:disable-next-line", "/* tslint:enable */"}},
    {"typescript/ban-tslint-comment", "// see tslint:disable\nf('tslint:disable');\n// tslint: a", nil},

    {"typescript/adjacent-overload-signatures", "interface A { b(): void; c: 1; 'b'(d: 1): void; (): void; e: 1; (f: 1): void; new (): A; g: 1; new (h: 1): A; }", []string{"'b'(d: 1): void;", "(f: 1): void;", "new (h: 1): A;"}},
    {"typescript/adjacent-overload-signatures", "declare function a(): void; f(); declare function a(b: 1): void;", []string{"declare function a(b: 1): void;"}},
    {"typescript/adjacent-overload-signatures", "{ function a(): void; f(); function a(b: 1): void; } function c() { function d(): void; function d(e: 1): void; f(); }", []string{"function a(b: 1): void;"}},
    {"typescript/adjacent-overload-signatures", "class A { static b(): void; static b(c?) {} b() {} d: 1; static e() {} f: 1; e() {} } declare function a(): void; declare function a(b: 1): void; f();", nil},

    {"typescript/no-extraneous-class", "class A {} class B { static c = 1; static {} ; } class C { constructor() {} } class D { constructor() { e(); } static f = 1; }", []string{"class A {}", "class B { static c = 1; static {} ; }", "class C { constructor() {} }", "class D { constructor() { e(); } static f = 1; }"}},
    // The page of the rule accepts `implements` against upstream: the instances
    // stand for the interface.
    {"typescript/no-extraneous-class", "class A { constructor(private b) {} } class B extends A {} class C { static d = 1; e = 1; } class F implements G {}", nil},

    {"typescript/no-useless-constructor", "class A { constructor() {} } class B { public constructor(_a: string) {} } class C extends A { constructor(...args) { super(...args); } }", []string{"constructor() {}", "public constructor(_a: string) {}", "constructor(...args) { super(...args); }"}},
    {"typescript/no-useless-constructor", "class A { private constructor() {} } class B { protected constructor() {} } class C { constructor(@d() a) {} } class E { constructor(readonly a) {} } class F { constructor() { b(); } }", nil},
    {"typescript/no-useless-constructor", "class A extends B { constructor() {} } class C extends B { public constructor(...args) { super(...args); } } class D extends B { constructor(a) { super(a); } }", nil},
    {"typescript/no-useless-constructor", "class A extends B { constructor() { super(...arguments); } } class C extends B { constructor(a, b) { super(...arguments); } }", []string{"constructor() { super(...arguments); }", "constructor(a, b) { super(...arguments); }"}},

    {"typescript/no-useless-empty-export", "export {}; import a from 'a';", []string{"export {};"}},
    {"typescript/no-useless-empty-export", "export {}; import a = require('a');", []string{"export {};"}},
    {"typescript/no-useless-empty-export", "export {}; export type A = 1;", []string{"export {};"}},
    {"typescript/no-useless-empty-export", "export {}; export import a = b.c;", []string{"export {};"}},
    {"typescript/no-useless-empty-export", "export {}; import a = b.c;", nil},
    {"typescript/no-useless-empty-export", "declare module 'a' { export {}; export { b }; } declare module 'c' { export {}; export = d; }", []string{"export {};", "export {};"}},
    {"typescript/no-useless-empty-export", "declare module 'a' { export const b: 1; import c from 'c'; export {}; } declare namespace d { export const e: 1; export {}; }", nil},

    {"prefer-numeric-literals", "parseInt('11', 2); Number.parseInt(`7`, 8); globalThis.parseInt('f', 16);", []string{"parseInt('11', 2)", "Number.parseInt(`7`, 8)", "globalThis.parseInt('f', 16)"}},
    {"prefer-numeric-literals", "parseInt('1', 10); parseInt(a, 2); parseInt('1'); Number('1'); a.parseInt('1', 2); function f(parseInt) { parseInt('1', 2); }", nil},

    {"typescript/no-unsafe-function-type", "let a: Function; class B implements Function {} interface C extends Function {}", []string{"Function", "Function", "Function"}},
    {"typescript/no-unsafe-function-type", "class B extends Function {} let a: b.Function; f(Function);", nil},
    {"typescript/no-wrapper-object-types", "let a: String; interface B extends Number {} class C implements Object {}", []string{"String", "Number", "Object"}},
    {"typescript/no-wrapper-object-types", "class B extends String {} let a: b.Number; String(c);", nil},

    // Only the longest chain is reported, and a further `&&` need not continue it.
    {"typescript/prefer-optional-chain", "a && a.b && c; a && a.b && a.b.c; a && a[0]; a && a.b && a.b.c && d && e;", []string{"a && a.b", "a && a.b && a.b.c", "a && a[0]", "a && a.b && a.b.c"}},
    {"typescript/prefer-optional-chain", "a && b.c; a && ab.c; a || a.b; a && a.b(1); a && b[0];", nil},
    {"typescript/prefer-optional-chain", "a.b && a.b\n.c; a !== null && a !== undefined && a.b; a[0] && a[0].b; a && a!.b; a && (a).b; null != a && a.b.c; a.b && a.b(); a && a.b().c; this.a && this['a'].b; a?.b && a?.b.c;", []string{"a.b && a.b\n.c", "a !== null && a !== undefined && a.b", "a[0] && a[0].b", "a && a!.b", "a && (a).b", "null != a && a.b.c", "a.b && a.b()", "a && a.b().c", "this.a && this['a'].b", "a?.b && a?.b.c"}},
    {"typescript/prefer-optional-chain", "a && a?.b; a.b && a.b?.(); a && a(); a && a().b; a && (a as B).c; a && a.b(1).c; f() && f().a; a !== 1 && a.b; a[i++] && a[i++].b; a && b[a]; a && b(a); a && `${a.b}`; a = b && a.b;", nil},
  } {
    engine, err := newRuleSnapshotEngine(row.rule, nil)
    if err != nil {
      t.Fatal(err)
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTS(t, row.source)}, nil) {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s on %q reports %q, want %q", row.rule, row.source, got, row.want)
    }
  }

  // JSX may read an import that no identifier of the file names.
  engine, err := newRuleSnapshotEngine("typescript/consistent-type-imports", nil)
  if err != nil {
    t.Fatal(err)
  }
  for _, row := range []struct {
    source string
    want   int
  }{
    {"import React from 'r'; let a: React.FC; const b = <div />;", 0},
    {"import * as React from 'r'; let a: React.FC; const b = <></>;", 0},
    {"import { React } from 'r'; let a: React; const b = <div></div>;", 0},
    {"import { h, A } from 'h'; let a: A; const b = <div />;", 1},
    {"import { h } from 'h'; const b = <div />;", 0},
    {"import { h } from 'h'; let a: h.JSX.A; const b = <div />;", 0},
    {"import { A } from 'a'; let a: A; const b = <div />;", 1},
    {"import React from 'r'; let a: React.FC;", 1},
  } {
    if got := engine.Run([]*shimast.SourceFile{parseTSXFile(t, "/virtual/test.tsx", row.source)}, nil); len(got) != row.want {
      t.Errorf("consistent-type-imports reports %d imports of %q, want %d", len(got), row.source, row.want)
    }
  }

  assertFixSnapshot(t, "typescript/no-extra-non-null-assertion",
    "a!?.b; a!?.[b]; a!?.(); (a!)?.b; (a!)!;\n",
    "a?.b; a?.[b]; a?.(); (a)?.b; (a!);\n")
  // A tab or a comment may follow the modifier, and `type as` imports the type `as`.
  assertFixSnapshot(t, "typescript/no-import-type-side-effects",
    "import { type\tA, type/* b */B, type as } from 'a';\n",
    "import type { A, /* b */B, as } from 'a';\n")
  // No primitive can stand in a heritage clause.
  assertFixSnapshot(t, "typescript/no-wrapper-object-types",
    "let a: String; interface B extends Number {} class C implements Boolean {}\n",
    "let a: string; interface B extends Number {} class C implements Boolean {}\n")
}
