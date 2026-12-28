package linthost

import "testing"

// TestCommandFormatLaysOutStatementsAndBodies verifies that every statement and
// every nonempty body gets its own lines, wherever the body stands.
//
// Several rules meet on such a line: one splits statements, one claims the
// braces, one adds terminators, one spaces tokens and one decides the width.
// A body written on one line is where they can leave a half-finished layout.
//
//  1. Write statements and bodies on shared lines, with LF and CRLF ends.
//  2. Write the forms that must stay: empty bodies, bodies without braces and
//     canonical braces.
//  3. Format each source and require the authored layout.
//
// @evidence contracts/testing.md#behavioral-verification The engine and passes of the format command decide every whole text.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored in Prettier 3's layout; none is derived from the formatter. No installed Prettier takes part.
// @evidence contracts/testing.md#distinguishing-cases Each expanded body stands beside its empty or braceless form, which a rule that expands every body would change. Exact text also rejects a line feed alone in a CRLF file.
// @evidence contracts/testing.md#execution-ownership Every source is parsed and formatted in memory.
func TestCommandFormatLaysOutStatementsAndBodies(t *testing.T) {
  assertFormatCases(t, map[string]any{}, []formatCase{
    // Statements on a shared line. The last call fits only after the split.
    {
      name: "statements_on_an_indented_line",
      src:  "  const a: string = \"Hello, World!\"; let b: number = 42; var c: boolean = true; console.log(a, b, c);\n\n\n  \n",
      want: `const a: string = "Hello, World!";
let b: number = 42;
var c: boolean = true;
console.log(a, b, c);
`,
    },
    {
      name: "call_that_fits_once_split",
      src:  "  const a = 1; const b = 2; console.log(\"aaaa\", \"bbbb\", \"cccc\", \"dddd\", \"eeee\", \"ffff\");\n",
      want: `const a = 1;
const b = 2;
console.log("aaaa", "bbbb", "cccc", "dddd", "eeee", "ffff");
`,
    },
    {
      name: "values_that_fit_once_split",
      src:  "const first = { a: 1, b: 2 }; const { c, d } = first; const second = { a: 1, b: 2 }; run(first);\n",
      want: "const first = { a: 1, b: 2 };\nconst { c, d } = first;\nconst second = { a: 1, b: 2 };\nrun(first);\n",
    },
    {
      name: "chain_that_fits_once_the_brace_moves",
      src:  "function f() {\n  const total = alphaAmount + bravoAmount + charlieAmount + deltaAmount + echos; }\n",
      want: "function f() {\n  const total = alphaAmount + bravoAmount + charlieAmount + deltaAmount + echos;\n}\n",
    },
    {
      name: "statements_in_a_nested_block",
      src:  "function f() {\n  if (x) {\n    const a = 1; const b = 2;\n  }\n}\n",
      want: "function f() {\n  if (x) {\n    const a = 1;\n    const b = 2;\n  }\n}\n",
    },
    {
      name: "token_spacing",
      src: `const x = 1
const a   =  1;
const b = 1+2;
const c = 1===1;
const i : number = 1;
const j = (n: number)=>n*2;
function run(v: number) {}
run (1);
if(x > 0) run(1);
`,
      want: `const x = 1;
const a = 1;
const b = 1 + 2;
const c = 1 === 1;
const i: number = 1;
const j = (n: number) => n * 2;
function run(v: number) {}
run(1);
if (x > 0) run(1);
`,
    },

    // Members end with a terminator, also behind padding.
    {
      name: "interface_on_one_line",
      src: `export interface Alpha { alpha: number }
export interface Bravo { alpha: number; bravo: string }
`,
      want: `export interface Alpha {
  alpha: number;
}
export interface Bravo {
  alpha: number;
  bravo: string;
}
`,
    },
    {
      name: "member_before_padding",
      src:  "interface Shape {\n  value: string   \n}\n",
      want: "interface Shape {\n  value: string;\n}\n",
    },

    // Declarations that share a line. Two width decisions there would undo each
    // other, so both abstain; one beside a plain binding is made.
    {
      name: "two_calls_share_a_declaration_line",
      src: `declare function normal(positions: number[], ids: number[]): number[];
function demo(mesh: { positions: number[] }, positions: number[], ids: number[]) {
  const a: number[] = normal(mesh.positions, ids), b: number[] = normal(positions, ids);
}
const independent = standalone("a long first argument", "a long second argument", "third");
const first = standalone("a long first argument", "a long second argument", "third"),
  second = 0;
`,
      want: `declare function normal(positions: number[], ids: number[]): number[];
function demo(
  mesh: { positions: number[] },
  positions: number[],
  ids: number[],
) {
  const a: number[] = normal(mesh.positions, ids), b: number[] = normal(positions, ids);
}
const independent = standalone(
  "a long first argument",
  "a long second argument",
  "third",
);
const first = standalone(
  "a long first argument",
  "a long second argument",
  "third",
),
  second = 0;
`,
    },
    {
      name: "one_call_shares_a_declaration_line",
      src: `const a = 0, b = standalone("a long first argument", "a long second argument", "third");
const c = standalone("a long first argument", "a long second argument", "third"), d = "plain";
`,
      want: `const a = 0, b = standalone(
  "a long first argument",
  "a long second argument",
  "third",
);
const c = standalone(
  "a long first argument",
  "a long second argument",
  "third",
), d = "plain";
`,
    },

    // Bodies of declarations and control flow.
    {
      name: "function_body",
      src:  "export function f1(n: number) { return n; }\n",
      want: "export function f1(n: number) {\n  return n;\n}\n",
    },
    {
      name: "if_else_bodies",
      src:  "export function go(n: number) {\n  if (n > 0) { return 1; } else { return 2; }\n}\n",
      want: "export function go(n: number) {\n  if (n > 0) {\n    return 1;\n  } else {\n    return 2;\n  }\n}\n",
    },
    {
      name: "for_body",
      src:  "export function f3(n: number) { for (let i = 0; i < n; i++) { log(i); } }\n",
      want: "export function f3(n: number) {\n  for (let i = 0; i < n; i++) {\n    log(i);\n  }\n}\n",
    },
    {
      name: "while_body",
      src:  "export function f4(n: number) { while (n) { n--; } }\n",
      want: "export function f4(n: number) {\n  while (n) {\n    n--;\n  }\n}\n",
    },
    {
      name: "try_catch_finally_bodies",
      src:  "export function f5() { try { g(); } catch (e) { h(); } finally { g(); } }\n",
      want: "export function f5() {\n  try {\n    g();\n  } catch (e) {\n    h();\n  } finally {\n    g();\n  }\n}\n",
    },
    {
      name: "class_and_method_bodies",
      src:  "export class C { m() { return 1; } }\n",
      want: "export class C {\n  m() {\n    return 1;\n  }\n}\n",
    },
    {
      name: "arrow_body",
      src:  "export const a = () => { return 1; };\n",
      want: "export const a = () => {\n  return 1;\n};\n",
    },
    {
      name: "case_body",
      src:  "export function f6(n: number) { switch (n) { case 1: { break; } } }\n",
      want: "export function f6(n: number) {\n  switch (n) {\n    case 1: {\n      break;\n    }\n  }\n}\n",
    },

    // Bodies inside an expression.
    {
      name: "object_method",
      src:  "export const o = { m() { return 1; } };\n",
      want: "export const o = {\n  m() {\n    return 1;\n  },\n};\n",
    },
    {
      name: "callback",
      src:  "run(() => { a(); b(); });\n",
      want: "run(() => {\n  a();\n  b();\n});\n",
    },
    {
      name: "function_expression_argument",
      src:  "run(function () { a(); });\n",
      want: "run(function () {\n  a();\n});\n",
    },
    {
      name: "array_element_callback",
      src:  "export const fns = [() => { a(); }];\n",
      want: "export const fns = [\n  () => {\n    a();\n  },\n];\n",
    },
    {
      name: "conditional_callbacks",
      src:  "export const fn = ready ? () => { a(); } : () => { b(); };\n",
      want: "export const fn = ready\n  ? () => {\n      a();\n    }\n  : () => {\n      b();\n    };\n",
    },
    {
      name: "parenthesized_object_method",
      src:  "run(() => ({ m() { return 1; } }));\n",
      want: "run(() => ({\n  m() {\n    return 1;\n  },\n}));\n",
    },
    {
      name: "callback_of_an_arrow_body_call",
      src:  "run(() => foo(() => { a(); }));\n",
      want: "run(() =>\n  foo(() => {\n    a();\n  }),\n);\n",
    },
    {
      name: "body_with_only_a_comment",
      src:  "run(() => { /* c */ });\n",
      want: "run(() => {\n  /* c */\n});\n",
    },

    // Statements inside a callback.
    {
      name: "callback_for_of",
      src:  "run(() => {\n  for (const x of xs) { f(x); }\n});\n",
      want: "run(() => {\n  for (const x of xs) {\n    f(x);\n  }\n});\n",
    },
    {
      name: "callback_for_in",
      src:  "run(() => {\n  for (const key in record) { visit(key); }\n});\n",
      want: "run(() => {\n  for (const key in record) {\n    visit(key);\n  }\n});\n",
    },
    {
      name: "callback_while",
      src:  "run(() => {\n  while (n) { n--; }\n});\n",
      want: "run(() => {\n  while (n) {\n    n--;\n  }\n});\n",
    },
    {
      name: "callback_for",
      src:  "run(() => {\n  for (let i = 0; i < n; i++) { f(i); }\n});\n",
      want: "run(() => {\n  for (let i = 0; i < n; i++) {\n    f(i);\n  }\n});\n",
    },
    {
      name: "callback_if_else",
      src:  "run(() => {\n  if (n) { f(n); } else { g(n); }\n});\n",
      want: "run(() => {\n  if (n) {\n    f(n);\n  } else {\n    g(n);\n  }\n});\n",
    },
    {
      name: "callback_try",
      src:  "run(() => {\n  try { f(); } catch (error) { g(error); } finally { h(); }\n});\n",
      want: "run(() => {\n  try {\n    f();\n  } catch (error) {\n    g(error);\n  } finally {\n    h();\n  }\n});\n",
    },
    {
      name: "callback_switch",
      src:  "run(() => {\n  switch (n) { case 1: f(); break; default: g(); }\n});\n",
      want: "run(() => {\n  switch (n) {\n    case 1:\n      f();\n      break;\n    default:\n      g();\n  }\n});\n",
    },
    {
      name: "callback_variable",
      src:  "run(() => {\n  const task = () => { f(); };\n});\n",
      want: "run(() => {\n  const task = () => {\n    f();\n  };\n});\n",
    },
    {
      name: "callback_throw",
      src:  "run(() => {\n  throw makeError(() => { f(); });\n});\n",
      want: "run(() => {\n  throw makeError(() => {\n    f();\n  });\n});\n",
    },

    // An empty body, and a type literal written on one line, stay.
    {name: "empty_function", src: "export function f() {}\n"},
    {name: "empty_interface", src: "export interface Gamma {}\n"},
    {name: "empty_class", src: "export class Empty {}\n"},
    {name: "empty_method", src: "export class C {\n  m() {}\n}\n"},
    {name: "empty_callback", src: "run(() => {});\n"},
    {name: "empty_object_method", src: "export const o = { m() {} };\n"},
    {name: "empty_function_expression", src: "run(function () {});\n"},
    {name: "empty_callback_in_an_array", src: "export const fns = [() => {}];\n"},
    {name: "inline_type_literal", src: "export type T = { a: number };\n"},

    // A body without braces stays beside its head.
    {name: "braceless_for", src: "run(() => {\n  for (const x of xs) f(x);\n});\n"},
    {name: "braceless_if", src: "run(() => {\n  if (n) f(n);\n});\n"},
    {name: "braceless_else", src: "run(() => {\n  if (n) {\n    f(n);\n  } else g(n);\n});\n"},

    // A brace that already leads its line stays, also behind a comment.
    {name: "canonical_else_catch_finally", src: `export function f(n: number) {
  if (n) {
    a();
  } else {
    b();
  }
  try {
    c();
  } catch (e) {
    d();
  } finally {
    e();
  }
}
`},
    {name: "comment_before_a_brace", src: "export function f() {\n  a(); /* trailing */\n}\n"},
    {name: "line_comment_above_a_brace", src: "export function f() {\n  a(); // trailing\n}\n"},
  })

  // A call that fits no line of its own breaks inside its broken head.
  assertFormatCases(t, map[string]any{"printWidth": 40}, []formatCase{{
    name: "calls_in_heads",
    src:  "if (standalone(\"alpha\", \"bravo\", \"charlie\")) {} else if (standalone(\"alpha\", \"bravo\", \"charlie\")) {}\n",
    want: `if (
  standalone(
    "alpha",
    "bravo",
    "charlie",
  )
) {} else if (
  standalone(
    "alpha",
    "bravo",
    "charlie",
  )
) {}
`,
  }})

  // The option names the ending of every line, also in a file that has the other
  // one or both. A template and an attribute keep their spaces and blank lines.
  assertFormatCases(t, map[string]any{}, []formatCase{
    {
      name: "crlf_file",
      src:  "const a = 1\r\nconst b = `x \r\n\r\n\r\ny`\n\r\n\r\nconst c = 2\r\n",
      want: "const a = 1;\nconst b = `x \n\n\ny`;\n\nconst c = 2;\n",
    },
    {name: "carriage_return_before_a_crlf", src: "const a = `x\r\r\ny`;\n"},
  })
  assertFormatCases(t, map[string]any{"endOfLine": "crlf", "printWidth": 50}, []formatCase{
    {
      name: "lf_file",
      src:  "const a = 1\nconst b = `x \n\n\ny`\r\n\n\nconst c = 2\n",
      want: "const a = 1;\r\nconst b = `x \r\n\r\n\r\ny`;\r\n\r\nconst c = 2;\r\n",
    },
    {
      name: "lf_attribute",
      ext:  ".tsx",
      src:  "const a = <p title=\"x  \n\n\n  y\" />;\n",
      want: "const a = <p title=\"x  \r\n\r\n\r\n  y\" />;\r\n",
    },
    {name: "carriage_return_before_a_crlf", src: "const a = `x\r\r\ny`;\r\n"},
    {
      name: "function_body",
      src:  "export function f(n: number) { return n; }\r\n",
      want: "export function f(n: number) {\r\n  return n;\r\n}\r\n",
    },
    {
      name: "callback",
      src:  "run(() => { a(); });\r\n",
      want: "run(() => {\r\n  a();\r\n});\r\n",
    },
    {
      name: "class_header_and_parameter_properties",
      src: "class Repository implements First, Second, Third, Fourth, Fifth, Sixth {\r\n" +
        "  constructor(private readonly a: Foo, private readonly b: Bar) {}\r\n" +
        "}\r\n",
      want: "class Repository\r\n" +
        "  implements\r\n" +
        "    First,\r\n    Second,\r\n    Third,\r\n    Fourth,\r\n    Fifth,\r\n    Sixth\r\n" +
        "{\r\n" +
        "  constructor(\r\n    private readonly a: Foo,\r\n    private readonly b: Bar,\r\n  ) {}\r\n" +
        "}\r\n",
    },
  })
}
