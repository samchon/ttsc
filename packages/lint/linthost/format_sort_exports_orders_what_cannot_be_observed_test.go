package linthost

import "testing"

// TestFormatSortExportsOrdersWhatCannotBeObserved verifies the order of
// exported names, of whole re-exports and of local declarations.
//
// Exported declarations come first, but only when the move cannot change what
// runs when. Declarations that merge move as one unit.
//
//  1. Write re-export runs, named lists, overloads with merged namespaces and
//     nested declaration files.
//  2. Add programs that would observe the move, and each kind of declaration
//     and initializer behind a type.
//  3. Run the rule alone and require the ordered text, or no finding, and
//     check a directive comment's target in both sorting rules.
//
// @evidence contracts/testing.md#behavioral-verification The rules decide parsed sources and their edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand from ECMAScript's evaluation order and TypeScript's declaration merging.
// @evidence contracts/testing.md#distinguishing-cases A type moves behind a value while a function whose setter would read a later constant stays. Merged declarations that stand apart or hold a detached comment stay too.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatSortExportsOrdersWhatCannotBeObserved(t *testing.T) {
  const (
    local     = "type Local = string;\n"
    overloads = "function make(x: string): string;\nfunction make(x: number): number;\nfunction make(x: string | number) { return x; }\n" +
      "namespace make { export interface Info { z: string; a: string } }\n"
    shape   = "interface Shape { z: string; a: string }\nnamespace Shape { export interface Info {} }\n"
    model   = "type Model = string;\nnamespace Model { export interface Info {} }\n"
    public  = "export const constant = (): number => 1;\n"
    exports = "export { Model, make as open, Shape };\n"
  )
  assertFormatRuleCases(t, "format/sort-exports", []formatRuleCase{
    {
      name:    "re-export runs",
      options: `{"endOfLine":"crlf","order":["<TYPES>","","<BUILTIN_MODULES>","<THIRD_PARTY_MODULES>","^[.]"]}`,
      src: "// Barrel header.\r\nexport * from \"./z\"; // z note\r\n// package note\r\nexport { z as Beta, a } from \"pkg\";\r\n" +
        "export type * from \"./types\";\r\nexport * from \"node:fs\";\r\n// Separate exports.\r\n\r\nexport * from \"./b\";\r\nexport * from \"./a\";\r\n",
      want: "// Barrel header.\r\nexport type * from \"./types\";\r\n\r\nexport * from \"node:fs\";\r\n// package note\r\n" +
        "export { a, z as Beta } from \"pkg\";\r\nexport * from \"./z\"; // z note\r\n// Separate exports.\r\n\r\nexport * from \"./a\";\r\nexport * from \"./b\";\r\n",
    },
    {
      name:    "named lists",
      options: `{"caseSensitive":true,"exportedFirst":false}`,
      src:     "interface Local {}\nexport type Public = Local;\nexport { type T as A, apple, z as Zebra, empty as \"\" };\nexport { /* keep */ y, b };\n",
      want:    "interface Local {}\nexport type Public = Local;\nexport { empty as \"\", z as Zebra, apple, type T as A };\nexport { /* keep */ y, b };\n",
    },
    {
      name: "names and modules without regard to case",
      src:  "export * from \"./B\";\nexport * from \"./a\";\nconst b = 1;\nexport { b, b as C, b as a };\n",
      want: "export * from \"./a\";\nexport * from \"./B\";\nconst b = 1;\nexport { b as a, b, b as C };\n",
    },
    {
      name:    "modules with regard to case",
      options: `{"caseSensitive":true}`,
      src:     "export * from \"./B\";\nexport * from \"./a\";\n",
    },
    {
      name: "nested namespaces",
      ext:  ".d.ts",
      src: "/** Local namespace. */\ndeclare namespace Local {\n  type Inside = string;\n  export namespace Nested {\n" +
        "    type Private = string;\n    export type Value = Private;\n  }\n}\nexport declare class Public {}\n",
      want: "export declare class Public {}\n/** Local namespace. */\ndeclare namespace Local {\n  export namespace Nested {\n" +
        "    export type Value = Private;\n    type Private = string;\n  }\n  type Inside = string;\n}\n",
    },

    {name: "merged declarations", src: local + overloads + shape + model + public + exports, want: overloads + shape + model + public + local + exports},
    {name: "default export", src: local + overloads + "export default make;\n", want: overloads + local + "export default make;\n"},
    {name: "export assignment", src: local + overloads + "export = make;\n", want: overloads + local + "export = make;\n"},
    {name: "class and namespace", src: "class Model {}\nnamespace Model { export interface Props {} }\n" + public},
    {name: "enum and namespace", src: "enum Kind { Z, A }\nnamespace Kind { export interface Info {} }\n" + public},
    {name: "function and runtime namespace", src: local + "function task() {}\nnamespace task { export const token = run(); }\n" + public},
    {name: "detached comment in a merge", src: "interface Model {}\n// Namespace section.\n\nnamespace Model { export interface Info {} }\n" + public},
    {name: "interfaces apart", src: "interface Model { z: string }\n" + public + "interface Model { a: string }\n"},
    {name: "namespaces apart", src: "namespace Model { export type First = string; }\n" + public + "namespace Model { export type Last = number; }\n"},

    {name: "type and value", src: "type Value = number;\nexport const value: Value = 1;\n", want: "export const value: Value = 1;\ntype Value = number;\n"},
    {
      name: "setter on the exports",
      src:  "export function read() { return local; }\nObject.defineProperty(exports, \"value\", { set() { read(); } });\nconst local = 1;\nexport const value = 2;\n",
    },
    {
      name: "setter on a namespace",
      src: "function Model() {}\nObject.defineProperty(Model, \"value\", { set() { Model.read(); } });\n" +
        "namespace Model {\n  export function read() { return local; }\n  const local = 1;\n  export const value = 2;\n}\n",
    },
    {
      name: "setter that calls its value",
      src: "function Model() {}\nObject.defineProperty(Model, \"read\", { set(read) { read(); } });\n" +
        "namespace Model {\n  const local = 1;\n  export function read() { return local; }\n}\n",
    },

    // The text around a moved statement.
    {name: "gaps keep their place", src: "type A = 1;\n\nexport const b = 1;\ntype C = 2;\n", want: "export const b = 1;\n\ntype A = 1;\ntype C = 2;\n"},
    {name: "one line", src: "type A = 1; export const b = 1;\n", want: "export const b = 1;\ntype A = 1;\n"},
    {name: "one line under crlf", options: `{"endOfLine":"crlf"}`, src: "type A = 1; export const b = 1;\r\n", want: "export const b = 1;\r\ntype A = 1;\r\n"},
    {name: "detached comment", src: "type A = 1;\n// Section.\n\nexport const b = 1;\n"},
    {name: "comment before a neighbor", src: "type A = 1; // note\nexport const b = 1; run();\n"},
    {name: "open end before a parenthesis", src: "type A = string\nexport function b() {}\n(run)();\n"},
    {name: "open end before a name", src: "type A = string\nexport function b() {}\nrun();\n", want: "export function b() {}\ntype A = string\nrun();\n"},
    {name: "closed end before a parenthesis", src: "type A = string;\nexport function b() {}\n(run)();\n", want: "export function b() {}\ntype A = string;\n(run)();\n"},
    {name: "body before a parenthesis", src: "interface A {}\nexport function b() {}\n(run)();\n", want: "export function b() {}\ninterface A {}\n(run)();\n"},
    {name: "missing body before a block", src: "declare function a(): void\nexport function b() {}\n{ run(); }\n"},
    {name: "missing body of a module before a block", src: "declare module \"a\"\nexport function b() {}\n{ run(); }\n"},
    {name: "missing body before a name", src: "declare function a(): void\nexport function b() {}\nrun();\n", want: "export function b() {}\ndeclare function a(): void\nrun();\n"},
    {name: "body before a block", src: "function a() {}\nexport function b() {}\n{ run(); }\n", want: "export function b() {}\nfunction a() {}\n{ run(); }\n"},
    {name: "re-exports over a blank line", src: "export * from \"./a\";\n\nexport * from \"./b\";\n", want: "export * from \"./a\";\nexport * from \"./b\";\n"},
    {name: "re-exports before a neighbor", src: "export * from \"./b\"; export * from \"./a\"; run();\n", want: "export * from \"./a\";\nexport * from \"./b\"; run();\n"},
    {name: "commented re-export before a neighbor", src: "export * from \"./b\"; // note\nexport * from \"./a\"; run();\n"},
    {name: "one re-export", src: "export * from \"./b\";\nrun();\nexport * from \"./a\";\n"},

    // What a list exports, and which declarations share a name.
    {name: "exported constant", src: "type Local = 1;\nconst value = 1;\nexport { value };\n", want: "const value = 1;\ntype Local = 1;\nexport { value };\n"},
    {name: "two constants", src: "const local = 1;\nexport const value = 2;\n"},
    {name: "module and interface", src: "declare module \"x\" {}\nexport interface x {}\n", want: "export interface x {}\ndeclare module \"x\" {}\n"},
    {name: "modules apart", src: "declare module \"x\" { type A = 1; }\n" + public + "declare module \"x\" { type B = 1; }\n"},
    {name: "empty namespace", src: "namespace A {}\n" + public, want: public + "namespace A {}\n"},
    {name: "dotted namespace of types", src: "namespace A.B { type C = 1; }\n" + public, want: public + "namespace A.B { type C = 1; }\n"},
    {name: "namespace that runs inside", src: "namespace A { namespace B { run(); } }\n" + public},
    {name: "namespace with an alias", src: "namespace A { import B = C; }\n" + public},
  })

  // An exported declaration moves above a type exactly when evaluating it
  // there runs nothing.
  moves := []formatRuleCase{}
  declare := func(pure bool, declarations ...string) {
    for _, declaration := range declarations {
      c := formatRuleCase{name: declaration, src: "type Local = string;\n" + declaration + "\n"}
      if pure {
        c.want = declaration + "\ntype Local = string;\n"
      }
      moves = append(moves, c)
    }
  }
  for _, initializer := range []string{
    "() => run()", "function () { run(); }", "\"a\"", "`a`", "1", "-1", "+1", "1n", "-1n", "/a/", "true", "false", "null",
    "(1)", "1 as const", "\"a\" satisfies string", "(-1 as number)",
  } {
    declare(true, "export const value = "+initializer+";")
  }
  for _, initializer := range []string{
    "run()", "other", "`${other}`", "-other", "-(1)", "!0", "+1n", "{}", "[]", "new Map()", "run() as string", "(run())",
  } {
    declare(false, "export const value = "+initializer+";")
  }
  declare(true,
    "export function run() {}", "export default function run() {}", "export default function () {}",
    "export interface A {}", "export default interface A {}", "export declare function run(): void;",
    "export declare let value: string;", "export declare const a: 1, b: 2;", "export declare class A {}",
    "export declare enum A {}", "export declare namespace A { let b: string; }",
  )
  declare(false,
    "export let value = 1;", "export var value = 1;", "export const a = 1, b = 2;", "export const { a } = other;",
    "export class A {}", "export default class {}", "export enum A {}", "export const enum A {}",
    "export namespace A { export let b = 1; }", "export import A = B.C;",
  )
  assertFormatRuleCases(t, "format/sort-exports", moves)

  // A directive reaches over a detached comment, so its target may not change.
  const directive = "// @ts-expect-error\n// External declaration.\n\n"
  for _, sorter := range []struct{ rule, z, b, c, d string }{
    {"format/sort-imports", "import type { Z } from \"./z\";\n", "import type { B } from \"./b\";\n", "import type { C } from \"./c\";\n", "import type { D } from \"./d\";\n"},
    {"format/sort-exports", "export * from \"./z\";\n", "export * from \"./b\";\n", "export * from \"./c\";\n", "export * from \"./d\";\n"},
  } {
    head := sorter.z + directive + sorter.b
    assertFormatRuleCases(t, sorter.rule, []formatRuleCase{
      {name: "directive " + sorter.rule, src: head + sorter.d + sorter.c, want: head + sorter.c + sorter.d},
    })
  }
}
