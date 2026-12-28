package linthost

import "testing"

// TestNoShadowComparesTypesMembersAndFunctionNamesAsUpstream verifies which
// names of types, enum members and named expressions `no-shadow` compares with the
// scopes around them.
//
// The rule once walked values alone, so a type parameter that hid an alias of the
// file passed. It also let the own name of a function pass at any place inside the
// variable around it, a call included.
//
//  1. Declare a type inside the scope of another type of its name, in each form
//     that declares one, and require the inner name.
//  2. Require silence between a type and a value, before a declaration that is not
//     hoisted, and where the inner code cannot read the outer name.
//  3. Repeat an outer name as an enum member, with and without quotes, and
//     require that an initializer of the enum reads the member.
//  4. Name a function expression like the variable or the parameter that takes it.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the registered rules on parsed TypeScript, and the reported texts are compared.
// @evidence contracts/testing.md#independent-expectations The rows follow the sources and the tests of no-shadow in typescript-eslint and ESLint with their default options. The language decides which name an enum initializer and the branches of a conditional type read.
// @evidence contracts/testing.md#distinguishing-cases Each reported form stands beside its nearest accepted one: a type beside a value, a hoisted alias beside a class, a static method beside an ordinary one, the true branch beside the false one, and an initializer beside the argument of a call.
// @evidence contracts/testing.md#execution-ownership Every row parses one short text in the lint Go process without a Program.
func TestNoShadowComparesTypesMembersAndFunctionNamesAsUpstream(t *testing.T) {
  const rule, reader = "no-shadow", "unicorn/consistent-assert"
  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {rule, "type A = 1; { type A = 2; }", []string{"A"}},
    {rule, "type A = 1; { interface A {} }", []string{"A"}},
    {rule, "interface A {} function f<A>(a: A) {}", []string{"A"}},
    {rule, "type A = 1; declare function f<A>(a: A): void;", []string{"A"}},
    {rule, "type A = 1; class B<A> {} interface C<A> {} type D<A> = A; type E = <A>() => A;", []string{"A", "A", "A", "A"}},
    {rule, "type A = 1; type B = { [A in C]: A };", []string{"A"}},
    {rule, "function f<A>() { return function <A>() {}; }", []string{"A"}},
    {rule, "function f(a: <A>() => <A>() => A): void;", []string{"A"}},
    {rule, "import type { A } from 'm'; import { type B } from 'm'; type C<A, B> = 1;", []string{"A", "B"}},
    {rule, "type A = 1; namespace B { type A = 2; }", []string{"A"}},

    // A type and a value of one name do not hide each other.
    {rule, "const a = 1; { type a = 2; } type b = 1; { const b = 2; }", nil},
    {rule, "class A {} function f<A>() {} import { B } from 'm'; function g<B>() {}", nil},
    {rule, "interface A {} const A = 1; { type A = 2; }", nil},
    {rule, "interface A {} const A = 1; { const A = 2; }", []string{"A"}},
    {rule, "const a = 1; function f() { type a = 1; { const a = 2; } }", nil},

    // An alias and an interface are hoisted.
    {rule, "type B<A> = 1; type A = 1;", []string{"A"}},
    {rule, "{ interface A {} } interface A {}", []string{"A"}},
    {rule, "type B<A> = 1; import type { A } from 'm'; { let C; } class C {}", nil},

    // A static method cannot read a type parameter of its class.
    {rule, "class A<B> { static c<B>() {} static d<B>(): void; }", nil},
    {rule, "class A<B> { c<B>() {} static d() { type B = 1; } }", []string{"B", "B"}},
    {rule, "type B = 1; class A { static c<B>() {} }", []string{"B"}},

    // `infer` declares a name for the true branch.
    {rule, "type A = 1; type B<C> = C extends infer A ? A : never;", []string{"A"}},
    {rule, "type B<C> = C extends (a: D<infer A>) => 1 ? A : C extends (...a: infer A) => 1 ? A : never;", nil},
    {rule, "type B<C> = C extends infer A ? C extends D<infer A> ? A : 1 : 2;", []string{"A"}},

    {rule, "const A = 1; enum E { A = 2, B }", []string{"A"}},
    {rule, "const A = 1; enum E { 'A' = 2, B }", []string{"'A'"}},
    {rule, "const A = 1; enum E { ['A'] = 2, 'B' = 3 }", []string{"['A']"}},
    {rule, "enum A { A }", []string{"A"}},
    {rule, "enum A { B, C = A.B } enum D { B }", nil},
    {rule, "declare module 'm' { type A = 1; } type A = 1; declare global { type A = 2; }", nil},
    // A namespace adds to the interface of its name and does not stand before it.
    {rule, "type A = 1; namespace B { interface A {} namespace A { let b; } }", []string{"A"}},
    {rule, "interface A {} namespace A { let b; } { type A = 1; }", []string{"A"}},
    {reader, "import assert from 'node:assert'; enum E { assert = 1, B = assert(x) }", nil},
    {reader, "import assert from 'node:assert'; enum E { 'assert' = 1, B = assert(x) }", nil},
    {reader, "import assert from 'node:assert'; enum E { ['assert'] = 1, B = assert(x) }", nil},
    {reader, "import assert from 'node:assert'; enum E { 'asserts' = 1, B = assert(x) }", []string{"assert"}},
    {reader, "import assert from 'node:assert'; enum E { B = assert(x) }", []string{"assert"}},

    {rule, "var a = f(function a() {});", []string{"a"}},
    {rule, "var a = { b: function a() {} };", []string{"a"}},
    {rule, "var a = (function a() {}) ? 1 : 2;", []string{"a"}},
    {rule, "var a = function () { return function a() {}; };", []string{"a"}},
    {rule, "var a = (function a() {}); var b = c || function b() {}; var d = c ? class d {} : c ?? function d() {};", nil},
    {rule, "function f(a = function a() {}) {} const { b = function b() {} } = c;", nil},
    {rule, "function f(a = g(function a() {})) {}", []string{"a"}},
  })
}
