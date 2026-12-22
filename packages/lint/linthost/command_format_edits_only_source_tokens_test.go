package linthost

import "testing"

// TestCommandFormatEditsOnlySourceTokens verifies formatting leaves text that
// only looks like syntax, because the parser alone knows where a template, JSX
// text or a JSDoc type ends.
//
//  1. Put comment-shaped, quote-shaped and declaration-shaped text where the
//     parser reads a template, JSX text, a regular expression or JSDoc.
//  2. Format every source as its own file of one project.
//  3. Require those files unchanged, beside real tokens the same rules rewrite.
//
// @evidence contracts/testing.md#behavioral-verification The public command formats real files and the test reads them back from disk.
// @evidence contracts/testing.md#independent-expectations Every expected text is authored here. An unchanged source is already in Prettier's layout.
// @evidence contracts/testing.md#distinguishing-cases A real comment, literal, parameter and declaration header still change, so a formatter that skips whole files fails.
// @evidence contracts/testing.md#execution-ownership One command per configuration owns a temporary project that the test removes.
func TestCommandFormatEditsOnlySourceTokens(t *testing.T) {
  assertFormatCases(t, map[string]any{}, []formatCase{
    {
      name: "template tail",
      src:  "const a = `${x}/** @return */`;\n",
    },
    {
      name: "template middle",
      src:  "const a = `${x}/** @return */${x}`;\n",
    },
    {
      name: "jsx text",
      ext:  ".tsx",
      src:  "const a = <p>/** @return */</p>;\n",
    },
    {
      name: "jsx attribute string",
      ext:  ".tsx",
      src:  "const a = <p title=\"x  \n\n\n  y\" />;\n",
    },
    {
      name: "regular expression",
      src:  "const a = /[/** @return */]/;\n",
    },
    {
      name: "comment behind a regular expression",
      src:  "const a = /[`]/;\n/** @return {number} */\nfunction f() {\n  return 1;\n}\n",
      want: "const a = /[`]/;\n/** @returns {number} */\nfunction f() {\n  return 1;\n}\n",
    },
    {
      name: "punctuation in a comment on the line of a statement",
      src:  "/* {a}; b: */ const a = 1;\n",
    },
    {
      name: "javascript comment with a quoted type",
      ext:  ".js",
      src:  "/**\n * @type {'x'}\n * @desc Text\n */\nconst a = 'x';\n",
      want: "/**\n * @type {'x'}\n * @description Text\n */\nconst a = \"x\";\n",
    },
    {
      name: "javascript type tag",
      ext:  ".js",
      src:  "/** @type {{ a: 'x', b?: Array<'y'> }} */\nconst a = { a: \"x\" };\n",
    },
    {
      name: "javascript tight type tag",
      ext:  ".js",
      src:  "/** @type {{a:'x',b?:string}} */\nconst a = { a: \"x\" };\n",
    },
    {
      name: "javascript typedef",
      ext:  ".js",
      src:  "/** @typedef {{a:'x',b?:string}} T */\n/** @typedef {import('./m').T} U */\n/**\n * @callback C\n * @param {'a'|'b'} p\n * @returns {void}\n */\nconst a = 1;\n",
    },
    {
      name: "javascript typedef on a statement line",
      ext:  ".js",
      src:  "/** @typedef {string} T */ const a = 1;\n",
    },
    {
      name: "javascript function tags",
      ext:  ".js",
      src:  "/**\n * @template {'a'|'b'} T\n * @param {T} x\n * @param {{a:'x'}} [y]\n * @returns {(a:'x')=>void}\n */\nfunction f(x, y) {\n  return () => {};\n}\n",
    },
    {
      name: "javascript this tag",
      ext:  ".js",
      src:  "/**\n * @this {Foo}\n */\nfunction f() {}\n",
    },
    {
      name: "javascript class tags",
      ext:  ".js",
      src:  "/**\n * @template T\n * @implements {Foo<T>}\n */\nclass A {\n  a = 1;\n}\n",
    },
    {
      name: "javascript class header behind tags",
      ext:  ".js",
      src:  "/** @template T */\nclass A   extends   B {}\n",
      want: "/** @template T */\nclass A extends B {}\n",
    },
    {
      name: "javascript arrow parameter",
      ext:  ".js",
      src:  "/**\n * @param {string} x\n * @returns {string}\n */\nconst f = x => x;\n",
      want: "/**\n * @param {string} x\n * @returns {string}\n */\nconst f = (x) => x;\n",
    },
    {
      name: "javascript cast",
      ext:  ".js",
      src:  "const a = /** @type {{a:'x'}} */ ({ a: \"x\" });\n",
    },
    {
      name: "javascript property tag",
      ext:  ".js",
      src:  "class A {\n  /** @type {'x'|undefined} */\n  a;\n  /** @type {{a:'x',b:string}} */\n  b = f();\n}\n",
    },
  })
  // The parser turns these tags into import and overload statements.
  assertFormatCases(t, map[string]any{"sortImports": true, "sortExports": true}, []formatCase{
    {
      name: "javascript import tag",
      ext:  ".js",
      src:  "/** @import { z, b } from './t' */\nimport { d, c } from \"./m\";\n",
      want: "/** @import { z, b } from './t' */\nimport { c, d } from \"./m\";\n",
    },
    {
      name: "javascript overload tag",
      ext:  ".js",
      src:  "/**\n * @overload\n * @param {'a'} x\n * @returns {void}\n */\nexport function f(x) {}\n",
    },
  })
  // Without its comma, `<T>` at the start of an expression opens a JSX element.
  assertFormatCases(t, map[string]any{"trailingComma": "none"}, []formatCase{
    {
      name: "tsx arrow type parameter",
      ext:  ".tsx",
      src:  "const f = <T,>(x: T) => x;\n",
    },
    {
      name: "tsx constrained arrow type parameter",
      ext:  ".tsx",
      src:  "const f = <T extends object,>(x: T) => x;\n",
      want: "const f = <T extends object>(x: T) => x;\n",
    },
    {
      name: "arrow type parameter",
      src:  "const f = <T,>(x: T) => x;\n",
      want: "const f = <T>(x: T) => x;\n",
    },
  })
}
