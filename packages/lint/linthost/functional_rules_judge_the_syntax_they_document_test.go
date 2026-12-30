package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestFunctionalRulesJudgeTheSyntaxTheyDocument verifies that every functional
// rule reports each form of the construct it names, and leaves alone what only
// looks like it.
//
// The rules once compared text and node kinds: `new Foo(x)` was a call of
// `newFoo`, `implements` was inheritance, and a function property was no
// function.
//
//  1. Run each rule on the forms it must report and on their nearest twins.
//  2. Require the exact text of every finding, in order.
//  3. Repeat with the options that decide between the two.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on parsed source and returns its findings.
// @evidence contracts/testing.md#independent-expectations The documentation of eslint-plugin-functional and the TypeScript grammar decide each authored row.
// @evidence contracts/testing.md#distinguishing-cases Every silent form stands beside the nearest form that must be reported.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestFunctionalRulesJudgeTheSyntaxTheyDocument(t *testing.T) {
  for _, row := range []struct {
    rule, options, source string
    want                  []string
  }{
    {"prefer-tacit", "", "f((x) => new Foo(x)); f((x) => typeof g(x)); f((x) => void g(x)); f((x) => !g(x));", nil},
    {"prefer-tacit", "", "f((x) => x(x)); f((x) => x.g(x)); f((x) => a[x](x)); f((x) => a?.g(x)); f((x) => g?.(x)); f((x) => a().g(x));", nil},
    {"prefer-tacit", "", "f(async (x) => g(x)); f((...x) => g(x)); f((x = 1) => g(x)); f(({ x }) => g(x)); f((x, y) => g(x)); f(() => g(x));", nil},
    {"prefer-tacit", "", "f((x) => g(x, 1)); f((x) => g(...x)); f((x) => g(y)); f((x) => { g(x); }); f((x) => { h(); return g(x); });", nil},
    {"prefer-tacit", "", "f(x => g(x)); f((x: Array<() => void>) => g(x)); f((x) => { return g(x); }); f((x) => g<A>(x)); f((x) => (g)((x))); f((é) => g(é));",
      []string{"x => g(x)", "(x: Array<() => void>) => g(x)", "(x) => { return g(x); }", "(x) => g<A>(x)", "(x) => (g)((x))", "(é) => g(é)"}},
    {"prefer-tacit", "", "f((x) => a.b.g(x)); f((x) => this.g(x)); f((x) => a['g'](x));", []string{"(x) => a.b.g(x)", "(x) => this.g(x)", "(x) => a['g'](x)"}},
    {"prefer-tacit", `{"checkMemberExpressions":false}`, "f((x) => a.g(x)); f((x) => a['g'](x)); f((x) => (g)(x));", []string{"(x) => (g)(x)"}},

    {"no-class-inheritance", "", "class A implements B {} (class implements B {});", nil},
    {"no-class-inheritance", "", "(class extends B {}); abstract class A implements B {}", []string{"class extends B {}", "abstract class A implements B {}"}},
    {"no-class-inheritance", "", "abstract class A extends B {}", []string{"abstract class A extends B {}", "abstract class A extends B {}"}},

    {"no-expression-statements", "", "'use strict'; function* f() { yield a; const b = yield a; }", nil},
    {"no-expression-statements", "", "'use x'.run(); ('use x'); 'user'; function* f() { g(yield a); }", []string{"'use x'.run();", "('use x');", "'user';", "g(yield a);"}},

    {"functional-parameters", "", "a.arguments; f({ arguments: 1 }); type F = (...a: string[]) => void; interface I { f(...a: string[]): void; }", nil},
    {"functional-parameters", "", "declare function f(...a: string[]): void; abstract class A { abstract f(...a: string[]): void; }", nil},
    {"functional-parameters", "", "const f = (arguments) => arguments;", nil},
    {"functional-parameters", "", "function f() { return { arguments }; } function g() { return arguments[0]; }", []string{"arguments", "arguments"}},
    {"functional-parameters", "", "class A { constructor(...a) {} f(...b) {} } (...c) => 1;", []string{"...a", "...b", "...c"}},
    {"functional-parameters", `{"enforceParameterCount":true}`, "declare function f(): void; const g = () => 1;", []string{"() => 1"}},
    {"functional-parameters", `{"enforceParameterCount":"exactlyOne"}`, "function f() {} const g = (a, b) => 1; const h = (a) => 1; class A { m() {} }", []string{"function f() {}", "(a, b) => 1", "m() {}"}},
    {"functional-parameters", `{"enforceParameterCount":"atLeastOne"}`, "const f = function () {}; const g = (a, b) => 1; const h = (a) => 1;", []string{"function () {}"}},
    {"functional-parameters", `{"enforceParameterCount":false}`, "const f = () => 1;", nil},
    {"functional-parameters", `{"allowRestParameter":true}`, "function f(...a) { arguments; }", []string{"arguments"}},
    {"functional-parameters", `{"allowArgumentsKeyword":true}`, "function f(...a) { arguments; }", []string{"...a"}},

    {"no-classes", "", "class A {} f(class {});", []string{"class A {}", "class {}"}},
    {"no-conditional-statements", "", "if (a) {} switch (b) {} c ? d : e; f && g;", []string{"if (a) {}", "switch (b) {}"}},
    {"no-loop-statements", "", "for (;;) {} for (a in b) {} for (a of c) {} while (d) {} do {} while (e); f.map(g);",
      []string{"for (;;) {}", "for (a in b) {}", "for (a of c) {}", "while (d) {}", "do {} while (e);"}},
    {"no-try-statements", "", "try { a; } catch {} try { b; } finally {}", []string{"try { a; } catch {}", "try { b; } finally {}"}},
    {"no-try-statements", `{"allowCatch":true}`, "try { a; } catch {} try { b; } finally {} try { c; } catch {} finally {}", []string{"try { b; } finally {}", "try { c; } catch {} finally {}"}},
    {"no-try-statements", `{"allowFinally":true}`, "try { a; } catch {} try { b; } finally {} try { c; } catch {} finally {}", []string{"try { a; } catch {}", "try { c; } catch {} finally {}"}},
    {"no-try-statements", `{"allowCatch":true,"allowFinally":true}`, "try { a; } catch {} finally {}", nil},

    {"no-return-void", "", "class A { constructor() { return; } set a(b) { return; } } type F = () => string; interface I { f(): string; }", nil},
    {"no-return-void", "", "class A { constructor() { f(() => { return; }); } get a(): void { return; } }", []string{"return;", "get a(): void { return; }", "return;"}},
    {"no-return-void", "", "type F = () => void; interface I { f(): void; (): void; new (): void; }", []string{"() => void", "f(): void;", "(): void;", "new (): void;"}},

    {"no-promise-reject", "", "import { Promise } from 'm'; Promise.reject(a);", nil},
    {"no-promise-reject", "", "declare const Promise: any; Promise.reject(a);", []string{"Promise.reject(a)"}},

    {"no-let", `{"ignoreIdentifierPattern":"^m"}`, "let ma, mb; let { a: mc, b: [md] } = c;", nil},
    {"no-let", `{"ignoreIdentifierPattern":"^m"}`, "let ma, b; ", []string{"let"}},
    {"no-let", `{"ignoreIdentifierPattern":"^m"}`, "let { mc: a } = c; let {} = c;", []string{"let", "let"}},

    {"no-let", `{"ignoreIdentifierPattern":["^m","^n"]}`, "let ma, nb; let c;", []string{"let"}},
    {"no-let", `{"allowInForLoopInit":true}`, "for (let i = 0; ; ) { let a; } for (let b of c) {} for (const d of e) {}", []string{"let", "let"}},
    {"no-let", `{"allowInFunctions":true}`, "let a; function f() { let b; } const g = () => { let c; }; class A { m() { let d; } static { let e; } }", []string{"let", "let"}},

    {"no-mixed-types", "", "type A = { f: () => void; g(): void; (): void; new (): A; [a: string]: (() => void) };", nil},
    {"no-mixed-types", "", "interface A { [a: string]: number; b: number; c: string[]; }", nil},
    {"no-mixed-types", "", "interface A { a: number; f: () => void; } type B = { g(): void; b; }", []string{"f: () => void;", "b;"}},
    {"no-mixed-types", "", "interface A { [a: string]: number; new (): A; }", []string{"new (): A;"}},

    {"immutable-data", "", "a.b++; --a.c; delete a.d; a[0] += 1; (a.e) = 1; a.f ??= 1; a++; --a; -a.g; a = 1; a.h === 1;", []string{"a.b", "a.c", "a.d", "a[0]", "(a.e)", "a.f"}},
    {"immutable-data", "", "class A { constructor(b) { this.a = 1; (this['c']) = 2; if (b) { this.d = 3; } } }", nil},
    {"immutable-data", "", "class A { constructor(b) { b.a = 1; this.c.d = 2; delete this.e; this.f++; g(() => { this.h = 3; }); } m() { this.i = 4; } static { this.j = 5; } }",
      []string{"b.a", "this.c.d", "this.e", "this.f", "this.h", "this.i", "this.j"}},
    {"immutable-data", "", "a.copyWithin(1); a.fill(1); a.pop(); a.push(1); a.reverse(); a.shift(); a.sort(); a.splice(1); a.unshift(1); a.add(1); a.clear(); a.delete(1); a.set(1, 2); a.map(b);",
      []string{"a.copyWithin", "a.fill", "a.pop", "a.push", "a.reverse", "a.shift", "a.sort", "a.splice", "a.unshift", "a.add", "a.clear", "a.delete", "a.set"}},
    {"immutable-data", `{"ignoreMapsAndSets":true}`, "a.add(1); a.clear(); a.delete(1); a.set(1, 2); a.push(1);", []string{"a.push"}},
    {"immutable-data", "", "[3, 1].sort(); [...a].reverse(); a.slice().sort().reverse(); new Map().set(1, 2).set(3, 4); Array.from(a).push(1); Object.keys(a).sort();", nil},
    {"immutable-data", "", "a.filter(b).sort(); 'a'.split('').reverse(); (a.concat(b) as A).sort(); a.union(b).add(1);", nil},
    {"immutable-data", "", "Array.of(a).push(1); Object.entries(a).sort(); a.map(b).fill(1).sort(); a.splice(1).sort();", []string{"a.splice"}},
    {"immutable-data", "", "a.sort().reverse(); a.get(b).set(1, 2); f().push(1);", []string{"a.sort().reverse", "a.sort", "a.get(b).set", "f().push"}},
    {"immutable-data", "", "function f(Array) { Array.from(a).push(1); }", []string{"Array.from(a).push"}},
    {"immutable-data", "", "Object.assign({}, a); Object.assign(a); Object.freeze(a, b); Object.assign(f(), a);", nil},
    {"immutable-data", "", "function f(Object) { Object.assign(a, b); }", nil},
    {"immutable-data", "", "Object.assign(a, b); Object.assign(a.b, c); Object.defineProperty(a, 'b', c); Object.defineProperties(a, b); Object.setPrototypeOf(a, b);",
      []string{"Object.assign(a, b)", "Object.assign(a.b, c)", "Object.defineProperty(a, 'b', c)", "Object.defineProperties(a, b)", "Object.setPrototypeOf(a, b)"}},
    {"immutable-data", `{"ignoreIdentifierPattern":"^draft$"}`, "Object.assign(draft, a); Object.assign(a, draft);", []string{"Object.assign(a, draft)"}},

    {"prefer-readonly-type", "", "class A { readonly a = 1; accessor b = 2; constructor(readonly c: string, d: string) {} } type B = { readonly [K in C]: 1 }; type D = { +readonly [K in C]: 1 }; interface E { readonly [a: string]: 1 }", nil},
    {"prefer-readonly-type", "", "class A { a = 1; static b; constructor(private c: string) {} }", []string{"a = 1;", "static b;", "private c: string"}},
    {"prefer-readonly-type", "", "type B = { [K in C]: 1 }; type D = { -readonly [K in C]: 1 }; interface E { [a: string]: 1 }", []string{"{ [K in C]: 1 }", "{ -readonly [K in C]: 1 }", "[a: string]: 1"}},
    {"prefer-readonly-type", "", "type A = readonly\n  string[]; type B = keyof [1];", []string{"[1]"}},
    {"prefer-readonly-type", `{"ignoreClass":"fieldsOnly"}`, "class A { a = 1; constructor(private b: string) {} }", []string{"private b: string"}},
    {"prefer-readonly-type", `{"ignoreInterface":true}`, "interface A { [a: string]: 1 } type B = { [a: string]: 1 };", []string{"[a: string]: 1"}},

    {"readonly-type", `{"prefer":"generic"}`, "type A = keyof B; type C = readonly\n  D[];", []string{"readonly\n  D[]"}},

    {"prefer-immutable-types", "", "let a: (b: readonly A[]) => string[]; let c: Readonly<A[]> | undefined; let d: T extends A[] ? 1 : 2; let e: { readonly [a: string]: 1 };", nil},
    {"prefer-immutable-types", "", "let a: A[] | undefined; let b: (A & Set<B>); let c: T extends 1 ? A[] : 2; let d: { [a: string]: 1 }; let e: { readonly [K in A]: B[] };",
      []string{"A[] | undefined", "(A & Set<B>)", "T extends 1 ? A[] : 2", "{ [a: string]: 1 }", "{ readonly [K in A]: B[] }"}},

    {"type-declaration-immutability", "", "interface A { readonly a: (b: C[]) => void; b(): C[]; readonly [c: string]: 1; } type B = { readonly a: readonly C[] };", nil},
    {"type-declaration-immutability", "", "interface A { [a: string]: 1; } type B = { [a: string]: 1 }; interface C { readonly [a: string]: D[]; }",
      []string{"interface A { [a: string]: 1; }", "type B = { [a: string]: 1 };", "interface C { readonly [a: string]: D[]; }"}},
    {"type-declaration-immutability", `{"ignoreInterfaces":true}`, "interface A { a: 1; } type B = { a: 1 };", []string{"type B = { a: 1 };"}},
    {"type-declaration-immutability", `{"rules":[{"identifiers":"^I"},{"identifiers":["^X","^T"]}]}`, "type IA = { a: 1 }; type TB = [1]; type C = { a: 1 };", []string{"type IA = { a: 1 };", "type TB = [1];"}},

    {"functional-parameters", `{"ignoreIdentifierPattern":"^arguments$"}`, "function f(...a) { arguments; }", []string{"...a"}},
    {"functional-parameters", `{"enforceParameterCount":true,"ignoreIdentifierPattern":"^f$"}`, "function f() {} class A { f() {} g() {} }", []string{"g() {}"}},
    {"functional-parameters", `{"enforceParameterCount":true,"ignoreIdentifierPattern":"^"}`, "function f() {} const g = () => 1;", []string{"() => 1"}},
    {"immutable-data", `{"ignoreIdentifierPattern":"^draft$"}`, "draft.a++; --draft.a; delete draft.a; draft.a.push(1); a.b++; --a.c; delete a.d; a.e.push(1);", []string{"a.b", "a.c", "a.d", "a.e.push"}},
    {"immutable-data", `{"ignoreCodePattern":"a[0]"}`, "a[0] = 1; a[1] = 1;", []string{"a[1]"}},
    {"prefer-readonly-type", `{"ignoreCodePattern":"^.1"}`, "type A = [1]; type B = [2];", []string{"[2]"}},
    {"prefer-readonly-type", `{"ignoreIdentifierPattern":"^Draft$"}`, "type A = Set<Draft>; type B = Set<C>;", []string{"Set<C>"}},
    {"prefer-readonly-type", `{"ignoreIdentifierPattern":"^draft"}`, "class A { draftA = 1; b = 2; }", []string{"b = 2;"}},
    {"prefer-readonly-type", `{"ignoreCollections":true}`, "type A = Map<B, C>; interface D { a: Set<1>; }", []string{"a: Set<1>;"}},
    {"prefer-readonly-type", `{"allowMutableReturnType":true}`, "type A = new () => B[]; type C = new (a: D[]) => 1;", []string{"D[]"}},
  } {
    var findings []*Finding
    if row.options == "" {
      findings = runFunctionalRule(t, "functional/"+row.rule, row.source)
    } else {
      findings = runFunctionalRuleWithOptions(t, "functional/"+row.rule, row.source, row.options)
    }
    var got []string
    for _, finding := range findings {
      got = append(got, row.source[finding.Pos:finding.End])
    }
    if !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s %s on %q reports %q, want %q", row.rule, row.options, row.source, got, row.want)
    }
  }

  // A field of a JavaScript file has no place for the modifier.
  engine, err := newRuleSnapshotEngine("functional/prefer-readonly-type", nil)
  if err != nil {
    t.Fatal(err)
  }
  script := parseSourceText(t, "/virtual/main.js", "class A { a = 1; }")
  if findings := engine.Run([]*shimast.SourceFile{script}, nil); len(findings) != 0 {
    t.Errorf("prefer-readonly-type reports %q in a JavaScript file", findings[0].Message)
  }
}
