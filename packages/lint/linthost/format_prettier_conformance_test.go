package linthost

import (
  "encoding/json"
  "fmt"
  "sort"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestFormatPrettierConformance verifies that every registered format rule
// alone brings its sources to the text Prettier 3.8.3 gives them.
//
// The expectations are Prettier's own output, recorded as text, so no formatter
// other than ttsc's runs. Rules that Prettier has no option for (`jsDoc`,
// `sortImports` and `sortExports`) hold sources that both leave as they are.
//
//  1. Match the corpus against the registered format rules and the node kinds
//     each of them visits.
//  2. Translate the public `format` block of a case through expandFormatBlock.
//  3. Run only the case's rule, so that another rule's difference cannot hide
//     the one being measured, and require the recorded text.
//
// @evidence contracts/testing.md#behavioral-verification Each case runs its owning rule under resolved public options and compares the whole text. A rule or a visited node kind without a case fails. Node-kind presence does not itself prove a rule callback ran for each kind.
// @evidence contracts/testing.md#independent-expectations Prettier 3.8.3 formatted these sources to these texts under the same options, through the Node comparison this table replaces.
// @evidence contracts/testing.md#distinguishing-cases The authored cases cover semicolon/member boundaries, ASI guards, width constructs, import effects and CRLF. Every rule with a Prettier option needs a case that changes. Dedicated tests verify the ordering and JSDoc transformations.
// @evidence contracts/testing.md#execution-ownership Sources are parsed and edited in memory. No disk, Node or Prettier takes part.
func TestFormatPrettierConformance(t *testing.T) {
  const first = "Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  const second = "Bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
  // governed writes one list of every kind a trailing comma ends.
  governed := func(comma string) string {
    parameters := func(indent string) string {
      return "(\n" + indent + "  firstParameter: " + first + ",\n" + indent + "  secondParameter: " + second + comma + "\n" + indent + ")"
    }
    names := "\n  " + first + ",\n  " + second + comma + "\n"
    return "const object = {\n  firstProperty: " + first + ",\n  secondProperty: " + second + comma + "\n};\n" +
      "const {" + names + "} = source;\n" +
      "const [" + names + "] = source;\n" +
      "new ConstructorWithLongName(" + names + ");\n" +
      "import {" + names + "} from \"module\";\n" +
      "export {" + names + "};\n" +
      "const expression = function " + parameters("") + " {};\n" +
      "const arrow = " + parameters("") + " => {};\n" +
      "class Value {\n  method" + parameters("  ") + " {}\n  constructor" + parameters("  ") + " {}\n" +
      "  get value() {\n    return this.stored;\n  }\n  set value(nextParameter: " + first + ") {}\n}\n" +
      "interface Shape {\n  method" + parameters("  ") + ": void;\n  " + parameters("  ") + ": void;\n  new " + parameters("  ") + ": Shape;\n}\n" +
      "type Callable = " + parameters("") + " => void;\n" +
      "type Constructable = new " + parameters("") + " => Shape;\n"
  }
  cases := []prettierConformanceCase{
    {
      rule: "format/whitespace", name: "operators-and-headers",
      src:  "let n:number=0;\nfor(let i=0;i<10;i++) n+=i;\nif(n>0) run (n);\nwhile(n>0) n-=1;\nconst f=(v:number)=>v+2;\nconst result=n?1:2;\nconst item=new C (1,2);\nfor (const v of values) run(v);\nfor (const k in data) run(k);\nconst o={ x:1 };\nconst { a=1 } = o;\nfunction add(x:number):number {\n  return x+1;\n}\nconst identity=function (x:number):number {\n  return x;\n};\n",
      want: "let n: number = 0;\nfor (let i = 0; i < 10; i++) n += i;\nif (n > 0) run(n);\nwhile (n > 0) n -= 1;\nconst f = (v: number) => v + 2;\nconst result = n ? 1 : 2;\nconst item = new C(1, 2);\nfor (const v of values) run(v);\nfor (const k in data) run(k);\nconst o = { x: 1 };\nconst { a = 1 } = o;\nfunction add(x: number): number {\n  return x + 1;\n}\nconst identity = function (x: number): number {\n  return x;\n};\n",
    },
    {
      rule: "format/whitespace", name: "member-types",
      src:  "type T={ value:number };\nclass C {\n  x:number=0;\n  get value():number {\n    return this.x;\n  }\n  f(x:number):void {}\n}\ninterface I {\n  x:number;\n  f(x:number):void;\n  (x:number):number;\n  new (x:number):I;\n}\nenum E {\n  A=1,\n}\n",
      want: "type T = { value: number };\nclass C {\n  x: number = 0;\n  get value(): number {\n    return this.x;\n  }\n  f(x: number): void {}\n}\ninterface I {\n  x: number;\n  f(x: number): void;\n  (x: number): number;\n  new (x: number): I;\n}\nenum E {\n  A = 1,\n}\n",
    },
    {
      rule: "format/whitespace", name: "crlf", format: map[string]any{"endOfLine": "crlf"},
      src:  "const value = 1;\n",
      want: "const value = 1;\r\n",
    },
    {
      rule: "format/whitespace", name: "default",
      src:  "const value = 1; ",
      want: "const value = 1;\n",
    },
    {
      rule: "format/arrow-parens", name: "default",
      src:  "const identity = value => value;\n",
      want: "const identity = (value) => value;\n",
    },
    {
      rule: "format/arrow-parens", name: "avoid", format: map[string]any{"arrowParens": "avoid"},
      src:  "const identity = (value) => value;\n",
      want: "const identity = value => value;\n",
    },
    {
      rule: "format/bracket-spacing", name: "mapped-type",
      src:  "type Picked = {[Key in keyof Source]: Source[Key]};\n",
      want: "type Picked = { [Key in keyof Source]: Source[Key] };\n",
    },
    {
      rule: "format/bracket-spacing", name: "import-attributes",
      src:  "import data from \"data\" with {type: \"json\"};\n",
      want: "import data from \"data\" with { type: \"json\" };\n",
    },
    {
      rule: "format/bracket-spacing", name: "bindings-and-clauses",
      src:  "import {read, write} from \"module\";\nexport {read, write};\nconst {value} = source;\ntype Shape = {value: string};\n",
      want: "import { read, write } from \"module\";\nexport { read, write };\nconst { value } = source;\ntype Shape = { value: string };\n",
    },
    {
      rule: "format/bracket-spacing", name: "disabled", format: map[string]any{"bracketSpacing": false},
      src:  "const value = { item: 1 };\n",
      want: "const value = {item: 1};\n",
    },
    {
      rule: "format/clause-join", name: "control-flow",
      src:  "if (ready)\n  run();\nwhile (ready)\n  tick();\nfor (let i = 0; i < count; i++)\n  visit(i);\nfor (const item of items)\n  visit(item);\nfor (const key in record)\n  visit(key);\n",
      want: "if (ready) run();\nwhile (ready) tick();\nfor (let i = 0; i < count; i++) visit(i);\nfor (const item of items) visit(item);\nfor (const key in record) visit(key);\n",
    },
    {
      rule: "format/clause-join", name: "keyword-and-label-anchored",
      src:  "if (ready)\n  run();\nelse\n  stop();\ndo\n  tick();\nwhile (ready);\nwith (scope)\n  visit();\nouter:\nfor (const item of items) {\n  break outer;\n}\n",
      want: "if (ready) run();\nelse stop();\ndo tick();\nwhile (ready);\nwith (scope) visit();\nouter: for (const item of items) {\n  break outer;\n}\n",
    },
    {
      rule: "format/brace-continuation", name: "pulled-up-and-pushed-down",
      src:  "if (a) {\n  x();\n}\nelse {\n  y();\n}\ntry {\n  x();\n}\ncatch (error) {\n  y();\n}\nfinally {\n  z();\n}\ndo {\n  tick();\n}\nwhile (ready);\nif (b) run(); else stop();\n",
      want: "if (a) {\n  x();\n} else {\n  y();\n}\ntry {\n  x();\n} catch (error) {\n  y();\n} finally {\n  z();\n}\ndo {\n  tick();\n} while (ready);\nif (b) run();\nelse stop();\n",
    },
    {
      rule: "format/declaration-header", name: "interface",
      src:  "interface Result\nextends Base {}\n",
      want: "interface Result extends Base {}\n",
    },
    {
      rule: "format/declaration-header", name: "class",
      src:  "class Result\nextends Base {}\n",
      want: "class Result extends Base {}\n",
    },
    {
      rule: "format/declaration-header", name: "multi-type-width", format: map[string]any{"printWidth": 50},
      src:  "interface Result extends First, Second, Third, Fourth, Fifth, Sixth {\n  value: number;\n}\n",
      want: "interface Result\n  extends\n    First,\n    Second,\n    Third,\n    Fourth,\n    Fifth,\n    Sixth {\n  value: number;\n}\n",
    },
    {
      rule: "format/indent", name: "tab-width", format: map[string]any{"tabWidth": 4},
      src:  "function value() {\n        return 1;\n}\n",
      want: "function value() {\n    return 1;\n}\n",
    },
    {
      rule: "format/indent", name: "tabs", format: map[string]any{"useTabs": true},
      src:  "function value() {\n    return 1;\n}\n",
      want: "function value() {\n\treturn 1;\n}\n",
    },
    {
      rule: "format/jsdoc", name: "extension-canonical", format: map[string]any{"jsDoc": true},
      src: "/**\n * @returns A value.\n */\nfunction value(): number {\n  return 1;\n}\n",
    },
    {
      rule: "format/orphan-semi", name: "asi-guard", format: map[string]any{"semi": false},
      src:  "// guard\n;\n(bar as Baz).qux()\n",
      want: "// guard\n;(bar as Baz).qux()\n",
    },
    {
      rule: "format/parameter-properties", name: "multiple-properties", format: map[string]any{"trailingComma": "none"},
      src:  "class Value {\n  constructor(private first: First, public second: Second) {}\n}\n",
      want: "class Value {\n  constructor(\n    private first: First,\n    public second: Second\n  ) {}\n}\n",
    },
    {
      rule: "format/parameter-properties", name: "override-only", format: map[string]any{"trailingComma": "none"},
      src:  "class Ctrl extends Base {\n  constructor(override rate: number, kind: string) {\n    super();\n  }\n}\n",
      want: "class Ctrl extends Base {\n  constructor(\n    override rate: number,\n    kind: string\n  ) {\n    super();\n  }\n}\n",
    },
    {
      rule: "format/print-width", name: "signatures", format: map[string]any{"printWidth": 40, "trailingComma": "none"},
      src:  "function f(first: number, second: number): void {}\nconst g = function () {};\nconst h = () => {};\nclass C {\n  constructor() {}\n  f() {}\n}\ninterface I {\n  f(): void;\n  (): number;\n  new (): I;\n}\ntype Fn = () => void;\ntype Factory = new () => C;\n",
      want: "function f(\n  first: number,\n  second: number\n): void {}\nconst g = function () {};\nconst h = () => {};\nclass C {\n  constructor() {}\n  f() {}\n}\ninterface I {\n  f(): void;\n  (): number;\n  new (): I;\n}\ntype Fn = () => void;\ntype Factory = new () => C;\n",
    },
    {
      rule: "format/print-width", name: "control-flow", format: map[string]any{"printWidth": 36, "trailingComma": "none"},
      src:  "if (firstCondition && secondCondition) run();\nwhile (ready) run();\nfor (;;) run();\nfor (const item of list) run();\nfor (const key in obj) run();\n",
      want: "if (\n  firstCondition &&\n  secondCondition\n)\n  run();\nwhile (ready) run();\nfor (;;) run();\nfor (const item of list) run();\nfor (const key in obj) run();\n",
    },
    {
      rule: "format/print-width", name: "object", format: map[string]any{"printWidth": 20},
      src:  "const value = { first: 1, second: 2, third: 3 };\n",
      want: "const value = {\n  first: 1,\n  second: 2,\n  third: 3,\n};\n",
    },
    {
      rule: "format/print-width", name: "array", format: map[string]any{"printWidth": 20},
      src:  "const values = [first, second, third];\n",
      want: "const values = [\n  first,\n  second,\n  third,\n];\n",
    },
    {
      rule: "format/print-width", name: "call", format: map[string]any{"printWidth": 24},
      src:  "process(aaaaaa, bbbbbb, cccccc);\n",
      want: "process(\n  aaaaaa,\n  bbbbbb,\n  cccccc,\n);\n",
    },
    {
      rule: "format/print-width", name: "new", format: map[string]any{"printWidth": 20},
      src:  "new Factory(aaaaaa, bbbbbb, cccccc);\n",
      want: "new Factory(\n  aaaaaa,\n  bbbbbb,\n  cccccc,\n);\n",
    },
    {
      rule: "format/print-width", name: "named-import", format: map[string]any{"printWidth": 30},
      src:  "import { alpha, bravo, charlie } from \"module\";\n",
      want: "import {\n  alpha,\n  bravo,\n  charlie,\n} from \"module\";\n",
    },
    {
      rule: "format/print-width", name: "named-export", format: map[string]any{"printWidth": 20},
      src:  "export { alpha, bravo, charlie };\n",
      want: "export {\n  alpha,\n  bravo,\n  charlie,\n};\n",
    },
    {
      rule: "format/print-width", name: "conditional", format: map[string]any{"printWidth": 40},
      src:  "const result = aaaaaaaaaa ? bbbbbbbbbb ? cccccccccc : dddddddddd : eeeeeeeeee;\n",
      want: "const result = aaaaaaaaaa\n  ? bbbbbbbbbb\n    ? cccccccccc\n    : dddddddddd\n  : eeeeeeeeee;\n",
    },
    {
      rule: "format/print-width", name: "statement-for",
      src:  "run(() => {\n  for (let i = 0; i < n; i++) { f(i); }\n});\n",
      want: "run(() => {\n  for (let i = 0; i < n; i++) {\n    f(i);\n  }\n});\n",
    },
    {
      rule: "format/print-width", name: "statement-for-of",
      src:  "run(() => {\n  for (const value of values) { f(value); }\n});\n",
      want: "run(() => {\n  for (const value of values) {\n    f(value);\n  }\n});\n",
    },
    {
      rule: "format/print-width", name: "statement-for-in",
      src:  "run(() => {\n  for (const key in record) { f(key); }\n});\n",
      want: "run(() => {\n  for (const key in record) {\n    f(key);\n  }\n});\n",
    },
    {
      rule: "format/print-width", name: "statement-while",
      src:  "run(() => {\n  while (ready) { tick(); }\n});\n",
      want: "run(() => {\n  while (ready) {\n    tick();\n  }\n});\n",
    },
    {
      rule: "format/print-width", name: "statement-if",
      src:  "run(() => {\n  if (ready) { start(); } else { stop(); }\n});\n",
      want: "run(() => {\n  if (ready) {\n    start();\n  } else {\n    stop();\n  }\n});\n",
    },
    {
      rule: "format/print-width", name: "statement-try",
      src:  "run(() => {\n  try { work(); } catch (error) { recover(error); } finally { cleanup(); }\n});\n",
      want: "run(() => {\n  try {\n    work();\n  } catch (error) {\n    recover(error);\n  } finally {\n    cleanup();\n  }\n});\n",
    },
    {
      rule: "format/print-width", name: "statement-switch",
      src:  "run(() => {\n  switch (value) { case 1: handle(); break; default: fallback(); }\n});\n",
      want: "run(() => {\n  switch (value) {\n    case 1:\n      handle();\n      break;\n    default:\n      fallback();\n  }\n});\n",
    },
    {
      rule: "format/print-width", name: "statement-variable",
      src:  "run(() => {\n  const task = () => { work(); };\n});\n",
      want: "run(() => {\n  const task = () => {\n    work();\n  };\n});\n",
    },
    {
      rule: "format/print-width", name: "statement-throw",
      src:  "run(() => {\n  throw makeError(() => { explain(); });\n});\n",
      want: "run(() => {\n  throw makeError(() => {\n    explain();\n  });\n});\n",
    },
    {
      rule: "format/print-width", name: "expression-block-object-member",
      src:  "export const value = { method() { return 1; } };\n",
      want: "export const value = {\n  method() {\n    return 1;\n  },\n};\n",
    },
    {
      rule: "format/print-width", name: "expression-block-callback",
      src:  "run(() => { first(); second(); });\n",
      want: "run(() => {\n  first();\n  second();\n});\n",
    },
    {
      rule: "format/print-width", name: "expression-block-array-element",
      src:  "export const callbacks = [() => { run(); }];\n",
      want: "export const callbacks = [\n  () => {\n    run();\n  },\n];\n",
    },
    {
      rule: "format/print-width", name: "expression-block-conditional-arm",
      src:  "export const callback = ready ? () => { start(); } : () => { stop(); };\n",
      want: "export const callback = ready\n  ? () => {\n      start();\n    }\n  : () => {\n      stop();\n    };\n",
    },
    {
      rule: "format/print-width", name: "expression-block-parenthesized-object-body",
      src:  "run(() => ({ method() { return 1; } }));\n",
      want: "run(() => ({\n  method() {\n    return 1;\n  },\n}));\n",
    },
    {
      rule: "format/print-width", name: "expression-block-call-bodied-arrow",
      src:  "run(() => nested(() => { work(); }));\n",
      want: "run(() =>\n  nested(() => {\n    work();\n  }),\n);\n",
    },
    {
      rule: "format/print-width", name: "expression-block-comment-only",
      src:  "run(() => { /* keep */ });\n",
      want: "run(() => {\n  /* keep */\n});\n",
    },
    {
      rule: "format/quote-props", name: "consistent-object", format: map[string]any{"quoteProps": "consistent"},
      src:  "const value = { first: 1, \"second-value\": 2 };\n",
      want: "const value = { \"first\": 1, \"second-value\": 2 };\n",
    },
    {
      rule: "format/quote-props", name: "class-method",
      src:  "class Value {\n  \"method\"(): void {}\n}\n",
      want: "class Value {\n  method(): void {}\n}\n",
    },
    {
      rule: "format/quote-props", name: "class-expression-and-types",
      src:  "const Value = class {\n  \"method\"(): void {}\n};\ninterface Shape {\n  \"value\": string;\n}\ntype Alias = {\n  \"name\": string;\n};\n",
      want: "const Value = class {\n  method(): void {}\n};\ninterface Shape {\n  value: string;\n}\ntype Alias = {\n  name: string;\n};\n",
    },
    {
      rule: "format/quote-props", name: "preserve-canonical", format: map[string]any{"quoteProps": "preserve"},
      src: "const value = { \"item\": 1 };\n",
    },
    {
      rule: "format/quotes", name: "single-quote", format: map[string]any{"singleQuote": true},
      src:  "const value = \"text\";\n",
      want: "const value = 'text';\n",
    },
    {
      rule: "format/quotes", name: "double-quote",
      src:  "const value = 'text';\n",
      want: "const value = \"text\";\n",
    },
    {
      rule: "format/semi", name: "all-asi-terminators",
      src:  "import value from \"value\"\nimport required = require(\"required\")\nexport * from \"all\"\nexport = value\nlet count = 1\ntype Count = number\nclass Value {\n  field = 1;\n  get value(): number {\n    return this.field;\n  }\n  set value(next: number) {\n    this.field = next;\n  }\n}\ninterface Shape {\n  value: string;\n  method(): void;\n  [key: string]: string;\n  (): void;\n  new (): Shape;\n}\nJSON.stringify(count)\nfunction loop() {\n  do {} while (false)\n  for (;;) {\n    break\n  }\n  for (;;) {\n    continue\n  }\n  return 1\n  throw 1\n}\ndebugger\n",
      want: "import value from \"value\";\nimport required = require(\"required\");\nexport * from \"all\";\nexport = value;\nlet count = 1;\ntype Count = number;\nclass Value {\n  field = 1;\n  get value(): number {\n    return this.field;\n  }\n  set value(next: number) {\n    this.field = next;\n  }\n}\ninterface Shape {\n  value: string;\n  method(): void;\n  [key: string]: string;\n  (): void;\n  new (): Shape;\n}\nJSON.stringify(count);\nfunction loop() {\n  do {} while (false);\n  for (;;) {\n    break;\n  }\n  for (;;) {\n    continue;\n  }\n  return 1;\n  throw 1;\n}\ndebugger;\n",
    },
    // A module, a function, a method and a constructor end with a terminator
    // only where they have no body.
    {
      rule: "format/semi", name: "declarations-without-a-body",
      src:  "export as namespace Library\ndeclare module \"shorthand\"\ndeclare function call(): void\ndeclare class Ambient {\n  constructor(value: string)\n  method(): void\n}\n",
      want: "export as namespace Library;\ndeclare module \"shorthand\";\ndeclare function call(): void;\ndeclare class Ambient {\n  constructor(value: string);\n  method(): void;\n}\n",
    },
    // Every member spelling of a body written across lines: the seven
    // type-member kinds, a class index signature and an ambient accessor take
    // the terminator, while the inline object type, the braced class accessor
    // and the comma-separated object-literal accessor stay untouched.
    {
      rule: "format/semi", name: "broken-member-terminators",
      src:  "interface Shape {\n  value: string\n  method(): void\n  [key: string]: string\n  (): void\n  new (): Shape\n  get first(): string\n  set first(next: string)\n}\ntype Broken = {\n  name: string\n};\ntype Inline = { name: string };\ndeclare class Ambient {\n  get first(): string\n}\nclass Value {\n  [key: string]: string\n  get first(): string {\n    return \"first\";\n  }\n}\nconst holder = {\n  get first(): string {\n    return \"first\";\n  },\n};\n",
      want: "interface Shape {\n  value: string;\n  method(): void;\n  [key: string]: string;\n  (): void;\n  new (): Shape;\n  get first(): string;\n  set first(next: string);\n}\ntype Broken = {\n  name: string;\n};\ntype Inline = { name: string };\ndeclare class Ambient {\n  get first(): string;\n}\nclass Value {\n  [key: string]: string;\n  get first(): string {\n    return \"first\";\n  }\n}\nconst holder = {\n  get first(): string {\n    return \"first\";\n  },\n};\n",
    },
    // A mapped type carries the same terminator through a kind that holds no
    // member node, and an authored `,` is the same separator spelled another way.
    {
      rule: "format/semi", name: "broken-mapped-type",
      src:  "type Mapped = {\n  [Key in string]: string\n};\n",
      want: "type Mapped = {\n  [Key in string]: string;\n};\n",
    },
    {
      rule: "format/semi", name: "comma-member-separator",
      src:  "type Shape = {\n  value: number,\n  name: string\n};\n",
      want: "type Shape = {\n  value: number;\n  name: string;\n};\n",
    },
    {
      rule: "format/semi", name: "disabled", format: map[string]any{"semi": false},
      src:  "const value = 1;\n",
      want: "const value = 1\n",
    },
    // A broken body loses every separator, while the flat body's inter-member
    // `;` is the one semi:false keeps.
    {
      rule: "format/semi", name: "disabled-members", format: map[string]any{"semi": false},
      src:  "interface Shape {\n  value: number;\n  name: string;\n}\ntype Flat = { first: number; second: string };\n",
      want: "interface Shape {\n  value: number\n  name: string\n}\ntype Flat = { first: number; second: string }\n",
    },
    {
      rule: "format/sort-exports", name: "extension-canonical", format: map[string]any{"sortExports": true},
      src: "export type Public = Local;\ntype Local = string;\nexport { alpha, beta } from \"module\";\nexport * from \"./local\";\n",
    },
    {
      rule: "format/sort-imports", name: "extension-canonical", format: map[string]any{"sortImports": true},
      src: "import { alpha, beta } from \"module\";\n",
    },
    {
      rule: "format/statement-split", name: "same-line-statements",
      src:  "const first = 1; const second = 2;\n",
      want: "const first = 1;\nconst second = 2;\n",
    },
    {
      rule: "format/ternary-nullish-parens", name: "all-positions",
      src:  "const value = first ?? second ? third ?? fourth : fifth ?? sixth;\n",
      want: "const value = (first ?? second) ? (third ?? fourth) : (fifth ?? sixth);\n",
    },
    {
      rule: "format/trailing-comma", name: "es5-type-level", format: map[string]any{"printWidth": 40, "trailingComma": "es5"},
      src:  "enum Values {\n  " + first + ",\n  " + second + "\n}\ntype Pair = [\n  " + first + ",\n  " + second + "\n];\nfunction pair<\n  " + first + ",\n  " + second + "\n>() {}\n",
      want: "enum Values {\n  " + first + ",\n  " + second + ",\n}\ntype Pair = [\n  " + first + ",\n  " + second + ",\n];\nfunction pair<\n  " + first + ",\n  " + second + ",\n>() {}\n",
    },
    {
      rule: "format/trailing-comma", name: "none-removes", format: map[string]any{"printWidth": 40, "trailingComma": "none"},
      src:  "const values = [\n  " + first + ",\n  " + second + ",\n];\ncallWithLongName(\n  " + first + ",\n  " + second + ",\n);\n",
      want: "const values = [\n  " + first + ",\n  " + second + "\n];\ncallWithLongName(\n  " + first + ",\n  " + second + "\n);\n",
    },
    {
      rule: "format/trailing-comma", name: "all-governed-list-kinds", format: map[string]any{"printWidth": 80, "trailingComma": "all"},
      src:  governed(""),
      want: governed(","),
    },
  }
  assertPrettierConformanceCorpusCoversFormatRules(t, cases)
  for _, c := range cases {
    format := c.format
    if format == nil {
      format = map[string]any{}
    }
    expanded, err := expandFormatBlock(format)
    if err != nil {
      t.Fatalf("%s/%s: %v", c.rule, c.name, err)
    }
    entry, ok := expanded[c.rule].([]any)
    if !ok || len(entry) != 2 {
      t.Fatalf("%s/%s: the format block does not enable the rule: %#v", c.rule, c.name, expanded[c.rule])
    }
    options, err := json.Marshal(entry[1])
    if err != nil {
      t.Fatal(err)
    }
    assertFormatRuleCases(t, c.rule, []formatRuleCase{{
      name:    c.rule + "/" + c.name,
      options: string(options),
      src:     c.src,
      want:    c.want,
    }})
  }
}

type prettierConformanceCase struct {
  rule, name string
  format     map[string]any
  src        string
  // want is Prettier's text, empty when it leaves the source as it is.
  want string
}

func assertPrettierConformanceCorpusCoversFormatRules(t *testing.T, cases []prettierConformanceCase) {
  t.Helper()
  covered := make(map[string]struct{}, len(cases))
  witnessed := make(map[string]bool, len(cases))
  visitCoverage := make(map[string]map[shimast.Kind]struct{}, len(cases))
  namedCases := make(map[string]struct{}, len(cases))
  for _, testCase := range cases {
    if testCase.rule == "" || testCase.name == "" {
      t.Fatalf("Prettier conformance cases require both rule and name: %+v", testCase)
    }
    key := testCase.rule + "/" + testCase.name
    if _, exists := namedCases[key]; exists {
      t.Fatalf("duplicate Prettier conformance case %q", key)
    }
    namedCases[key] = struct{}{}
    covered[testCase.rule] = struct{}{}
    if testCase.want != "" {
      witnessed[testCase.rule] = true
    }
    kinds := visitCoverage[testCase.rule]
    if kinds == nil {
      kinds = make(map[shimast.Kind]struct{})
      visitCoverage[testCase.rule] = kinds
    }
    for kind := range sourceNodeKinds(t, testCase.src) {
      kinds[kind] = struct{}{}
    }
  }
  var registeredNames []string
  for _, name := range AllRuleNames() {
    rule := LookupRule(name)
    if rule != nil && strings.HasPrefix(name, "format/") && isFormatRule(rule) {
      registeredNames = append(registeredNames, name)
    }
  }
  sort.Strings(registeredNames)
  var missing, missingWitness, missingVisits, unknown []string
  for _, name := range registeredNames {
    if _, exists := covered[name]; !exists {
      missing = append(missing, name)
      continue
    }
    if !witnessed[name] && !formatRuleHasNoPrettierOracle(name) {
      missingWitness = append(missingWitness, name)
    }
    for _, kind := range LookupRule(name).Visits() {
      if _, found := visitCoverage[name][kind]; !found {
        missingVisits = append(missingVisits, fmt.Sprintf("%s:%d", name, kind))
      }
    }
  }
  for name := range covered {
    if rule := LookupRule(name); rule == nil || !strings.HasPrefix(name, "format/") || !isFormatRule(rule) {
      unknown = append(unknown, name)
    }
  }
  sort.Strings(unknown)
  if len(missing) > 0 || len(missingWitness) > 0 || len(missingVisits) > 0 || len(unknown) > 0 {
    t.Fatalf("Prettier conformance corpus mismatch: missing=%v missingWitness=%v missingVisits=%v unknown=%v", missing, missingWitness, missingVisits, unknown)
  }
}

func formatRuleHasNoPrettierOracle(name string) bool {
  switch name {
  case "format/jsdoc", "format/sort-imports", "format/sort-exports":
    return true
  default:
    return false
  }
}

// sourceNodeKinds walks a parsed corpus source and returns every node kind it
// actually contains. The registry check above makes a new `Visits()` kind a
// test failure until a real case contains that syntax.
func sourceNodeKinds(t *testing.T, source string) map[shimast.Kind]struct{} {
  t.Helper()
  kinds := make(map[shimast.Kind]struct{})
  var walk func(*shimast.Node)
  walk = func(node *shimast.Node) {
    if node == nil {
      return
    }
    kinds[node.Kind] = struct{}{}
    node.ForEachChild(func(child *shimast.Node) bool {
      walk(child)
      return false
    })
  }
  walk(parseTS(t, source).AsNode())
  return kinds
}
