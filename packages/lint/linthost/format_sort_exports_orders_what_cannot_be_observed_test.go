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
//  2. Add programs that would observe the move.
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
  })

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
