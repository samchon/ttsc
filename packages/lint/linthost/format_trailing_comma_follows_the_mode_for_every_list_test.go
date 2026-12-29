package linthost

import "testing"

// TestFormatTrailingCommaFollowsTheModeForEveryList verifies which lists take a
// comma behind their last item under each mode, and which can take none.
//
// "all" ends every list whose bracket stands on its own line. "es5" leaves out
// the parameters and arguments that only ES2017 allows a comma in, and "none"
// leaves out every list. A rest element must not be followed by a comma in any
// mode, because that is a syntax error.
//
//  1. Write one source per list kind the grammar has, broken and on one line.
//  2. Run the rule alone under the mode the case names.
//  3. Require the comma added, removed or left as it was.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand from the ECMAScript grammar and Prettier's three documented modes.
// @evidence contracts/testing.md#distinguishing-cases The same lists stand under "all" and "es5" with opposite results. Spreads stand beside rest elements, and a broken bracket beside one on the item's line.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatTrailingCommaFollowsTheModeForEveryList(t *testing.T) {
  assertFormatRuleCases(t, "format/trailing-comma", []formatRuleCase{
    // The default mode is "all".
    {name: "array", src: "const xs = [\n  1,\n  2,\n  3\n];\n", want: "const xs = [\n  1,\n  2,\n  3,\n];\n"},
    {
      name: "every list of a file",
      src:  "const xs = [\n  1,\n  2\n];\nconst ys = [\n  3,\n  4\n];\n",
      want: "const xs = [\n  1,\n  2,\n];\nconst ys = [\n  3,\n  4,\n];\n",
    },
    {name: "object", src: "const obj = {\n  a: 1,\n  b: 2\n};\n", want: "const obj = {\n  a: 1,\n  b: 2,\n};\n"},
    {name: "array spread", src: "const combined = [\n  aa,\n  ...rest\n];\n", want: "const combined = [\n  aa,\n  ...rest,\n];\n"},
    {name: "object spread", src: "const merged = {\n  a,\n  ...o\n};\n", want: "const merged = {\n  a,\n  ...o,\n};\n"},
    {name: "array assignment target", src: "[\n  a,\n  b\n] = arr;\n", want: "[\n  a,\n  b,\n] = arr;\n"},
    {name: "object assignment target", src: "({\n  a,\n  b\n} = obj);\n", want: "({\n  a,\n  b,\n} = obj);\n"},
    {name: "object pattern", src: "const {\n  a,\n  b: c = 1\n} = obj;\n", want: "const {\n  a,\n  b: c = 1,\n} = obj;\n"},
    {name: "array pattern", src: "const [\n  a,\n  b\n] = arr;\n", want: "const [\n  a,\n  b,\n] = arr;\n"},
    {name: "object pattern under es5", options: `{"mode":"es5"}`, src: "const {\n  a\n} = obj;\n", want: "const {\n  a,\n} = obj;\n"},
    {
      name: "pattern of a parameter",
      src:  "function f({\n  a,\n  b\n}: P) {}\n",
      want: "function f({\n  a,\n  b,\n}: P) {}\n",
    },
    {name: "patterns under none", options: `{"mode":"none"}`, src: "const { a, } = obj;\nconst [\n  b,\n] = arr;\n", want: "const { a } = obj;\nconst [\n  b\n] = arr;\n"},
    {name: "holes of a pattern", options: `{"mode":"none"}`, src: "const [a, ,] = arr;\nconst [,] = arr;\nconst [\n  ,\n] = arr;\n"},
    {
      name: "named import",
      src:  "import {\n  readFileSync,\n  writeFileSync\n} from \"node:fs\";\n",
      want: "import {\n  readFileSync,\n  writeFileSync,\n} from \"node:fs\";\n",
    },
    {name: "named export", src: "export {\n  alpha,\n  beta\n};\n", want: "export {\n  alpha,\n  beta,\n};\n"},
    {
      name: "call arguments",
      src:  "JSON.stringify(\n  {\n    a: 1,\n    b: 2,\n  },\n  null,\n  2\n);\n",
      want: "JSON.stringify(\n  {\n    a: 1,\n    b: 2,\n  },\n  null,\n  2,\n);\n",
    },
    {name: "new arguments", src: "const r = new Foo(\n  1,\n  2\n);\n", want: "const r = new Foo(\n  1,\n  2,\n);\n"},
    {
      name: "function parameters",
      src:  "function add(\n  left: number,\n  right: number\n): number {\n  return left + right;\n}\n",
      want: "function add(\n  left: number,\n  right: number,\n): number {\n  return left + right;\n}\n",
    },
    {
      name: "function expression parameters",
      src:  "const add = function (\n  left: number,\n  right: number\n): number {\n  return left + right;\n};\n",
      want: "const add = function (\n  left: number,\n  right: number,\n): number {\n  return left + right;\n};\n",
    },
    {
      name: "arrow parameters",
      src:  "const add = (\n  left: number,\n  right: number\n): number => left + right;\n",
      want: "const add = (\n  left: number,\n  right: number,\n): number => left + right;\n",
    },
    {
      name: "method parameters",
      src:  "class Calculator {\n  add(\n    left: number,\n    right: number\n  ): number {\n    return left + right;\n  }\n}\n",
      want: "class Calculator {\n  add(\n    left: number,\n    right: number,\n  ): number {\n    return left + right;\n  }\n}\n",
    },
    {
      name: "decorated parameter",
      src:  "class Service {\n  method(\n    plain: number,\n    @inject(\"TOKEN\") tagged: number\n  ): number {\n    return plain + tagged;\n  }\n}\n",
      want: "class Service {\n  method(\n    plain: number,\n    @inject(\"TOKEN\") tagged: number,\n  ): number {\n    return plain + tagged;\n  }\n}\n",
    },
    {
      name: "constructor parameters",
      src:  "class Point {\n  constructor(\n    public readonly x: number,\n    private y: number\n  ) {}\n}\n",
      want: "class Point {\n  constructor(\n    public readonly x: number,\n    private y: number,\n  ) {}\n}\n",
    },
    {
      name: "setter parameter",
      src:  "class Box {\n  set value(\n    next: number\n  ) {\n    this._value = next;\n  }\n}\n",
      want: "class Box {\n  set value(\n    next: number,\n  ) {\n    this._value = next;\n  }\n}\n",
    },
    {
      name: "call signature parameters",
      src:  "interface Combiner {\n  (\n    left: number,\n    right: number\n  ): number;\n}\n",
      want: "interface Combiner {\n  (\n    left: number,\n    right: number,\n  ): number;\n}\n",
    },
    {
      name: "construct signature parameters",
      src:  "interface PointFactory {\n  new (\n    x: number,\n    y: number\n  ): { x: number; y: number };\n}\n",
      want: "interface PointFactory {\n  new (\n    x: number,\n    y: number,\n  ): { x: number; y: number };\n}\n",
    },
    {
      name: "method signature parameters",
      src:  "interface Calculator {\n  add(\n    left: number,\n    right: number\n  ): number;\n}\n",
      want: "interface Calculator {\n  add(\n    left: number,\n    right: number,\n  ): number;\n}\n",
    },
    {
      name: "function type parameters",
      src:  "type BinaryOp = (\n  left: number,\n  right: number\n) => number;\n",
      want: "type BinaryOp = (\n  left: number,\n  right: number,\n) => number;\n",
    },
    {
      name: "constructor type parameters",
      src:  "type PointCtor = new (\n  x: number,\n  y: number\n) => { x: number; y: number };\n",
      want: "type PointCtor = new (\n  x: number,\n  y: number,\n) => { x: number; y: number };\n",
    },
    {
      name: "tuple type",
      src:  "type Pair = [\n  number,\n  string\n];\n",
      want: "type Pair = [\n  number,\n  string,\n];\n",
    },
    {
      name: "type parameters",
      src:  "function pick<\n  T extends object,\n  K extends keyof T\n>(obj: T, key: K): T[K] {\n  return obj[key];\n}\n",
      want: "function pick<\n  T extends object,\n  K extends keyof T,\n>(obj: T, key: K): T[K] {\n  return obj[key];\n}\n",
    },
    {name: "array hole", options: `{"mode":"none"}`, src: "const a = [b, ,];\nconst c = [,];\n"},
    {name: "element behind an array hole", options: `{"mode":"none"}`, src: "const a = [, b,];\n", want: "const a = [, b];\n"},

    {
      name: "list beside type parameters without one",
      src:  "type A<T> = T extends Array<infer U> ? { [K in keyof U]: U[K] } : never;\nconst xs = [\n  1\n];\n",
      want: "type A<T> = T extends Array<infer U> ? { [K in keyof U]: U[K] } : never;\nconst xs = [\n  1,\n];\n",
    },

    // Lists that take none under "all".
    {name: "type arguments", src: "pick<\n  FirstType,\n  SecondType\n>(value);\n"},
    {name: "dynamic import", src: "const m = import(\n  \"./mod\"\n);\n"},
    {name: "call shaped like a dynamic import", src: "const m = load(\n  \"./mod\"\n);\n", want: "const m = load(\n  \"./mod\",\n);\n"},
    {name: "rest parameter", src: "function f(\n  a: string,\n  ...rest: number[]\n) {\n  return [a, ...rest];\n}\n"},
    {name: "object rest pattern", src: "const {\n  a,\n  ...rest\n} = obj;\n"},
    {name: "array rest pattern", src: "const [\n  a,\n  ...rest\n] = arr;\n"},
    {name: "array rest target", src: "[\n  aa,\n  ...arest\n] = arr;\n"},
    {name: "array rest target in an object", src: "({ x: [\n  aa,\n  ...arest\n] } = obj);\n"},
    {name: "array rest target of for-of", src: "for ([\n  aa,\n  ...arest\n] of values) {}\n"},
    {name: "array rest target of for-in", src: "for ([\n  aa,\n  ...arest\n] in values) {}\n"},
    {name: "object rest target", src: "({\n  ra,\n  ...rrest\n} = obj);\n"},
    {name: "object rest target in an array", src: "[{\n  ra,\n  ...rrest\n}] = arr;\n"},
    {name: "object rest target of for-of", src: "for ({\n  ra,\n  ...rrest\n} of values) {}\n"},
    {name: "object rest target of for-in", src: "for ({\n  ra,\n  ...rrest\n} in values) {}\n"},
    // The first list shows the rule ran on the file.
    {
      name: "empty lists",
      src:  "const nearby = [\n  value\n];\nfunction noop() {}\nfunction nullary(\n) {\n}\nconst empty = [];\nconst arr = [\n];\nconst obj = {};\nJSON.stringify();\nnew Date();\nnew Foo;\n",
      want: "const nearby = [\n  value,\n];\nfunction noop() {}\nfunction nullary(\n) {\n}\nconst empty = [];\nconst arr = [\n];\nconst obj = {};\nJSON.stringify();\nnew Date();\nnew Foo;\n",
    },
    {
      name: "lists on one line",
      src:  "const nearby = [\n  value\n];\nconst xs = [1, 2, 3];\nconst obj = { a: 1, b: 2 };\nJSON.stringify({ a: 1, b: 2 }, null, 2);\n",
      want: "const nearby = [\n  value,\n];\nconst xs = [1, 2, 3];\nconst obj = { a: 1, b: 2 };\nJSON.stringify({ a: 1, b: 2 }, null, 2);\n",
    },
    {name: "lists with their comma", src: "const xs = [\n  1,\n  2,\n];\nconst obj = {\n  a: 1,\n  b: 2,\n};\n"},
    {name: "bracket on the line of a broken item", src: "JSON.stringify({\n  a: 1,\n  b: 2,\n});\n"},
    {
      name: "bracket below a broken item",
      src:  "JSON.stringify({\n  a: 1,\n  b: 2,\n}\n);\n",
      want: "JSON.stringify({\n  a: 1,\n  b: 2,\n},\n);\n",
    },
    // The parameter has no parentheses, so the comma of the call in the body
    // is not its own.
    {name: "bare arrow parameter with a broken body", src: "const f = a => {\n  return foo(\n    a,\n  );\n};\n"},
    {name: "bare arrow parameter in a call", src: "const result = xs.map(a => {\n  return foo(\n    a,\n  );\n});\n"},

    // The comma belongs to the item, in front of a comment.
    {name: "line comment", src: "const xs = [\n  1,\n  2 // trailing\n];\n", want: "const xs = [\n  1,\n  2, // trailing\n];\n"},
    {name: "line comment behind the comma", src: "const xs = [\n  1,\n  2, // trailing\n];\n"},
    {name: "block comment", src: "const xs = [\n  1,\n  2/* note */\n];\n", want: "const xs = [\n  1,\n  2,/* note */\n];\n"},
    {name: "block comment before the bracket", src: "const xs = [\n  1,\n  2/* note */];\n"},

    // Other spaces and line ends of the language.
    {name: "comma behind another space", src: "const xs = [\n  1\u00a0,\n];\nf(\n  1 // c\u2028  ,\n);\n"},
    {
      name:    "none behind another space",
      options: `{"mode":"none"}`,
      src:     "const xs = [\n  1\u00a0,\n];\n",
      want:    "const xs = [\n  1\u00a0\n];\n",
    },
    {
      name: "bracket behind another space",
      src:  "function f(\n  a\n\u00a0) {}\nconst xs = [\u2028  1\u2028];\n",
      want: "function f(\n  a,\n\u00a0) {}\nconst xs = [\u2028  1,\u2028];\n",
    },

    // "es5" keeps the lists ES5 and TypeScript allow a comma in.
    {
      name:    "es5 enum",
      options: `{"mode":"es5"}`,
      src:     "enum Direction {\n  Up,\n  Down\n}\n",
      want:    "enum Direction {\n  Up,\n  Down,\n}\n",
    },
    {
      name:    "es5 type lists",
      options: `{"mode":"es5"}`,
      src:     "type Pair = [\n  First,\n  Second\n];\nfunction pair<\n  First,\n  Second\n>() {}\n",
      want:    "type Pair = [\n  First,\n  Second,\n];\nfunction pair<\n  First,\n  Second,\n>() {}\n",
    },
    {
      name:    "es5 array beside parameters",
      options: `{"mode":"es5"}`,
      src:     "const xs = [\n  1,\n  2\n];\nfunction f(\n  a: number,\n  b: number\n): number { return a + b; }\nf(1, 2);\n",
      want:    "const xs = [\n  1,\n  2,\n];\nfunction f(\n  a: number,\n  b: number\n): number { return a + b; }\nf(1, 2);\n",
    },
    // Each kind it leaves out stays without one and loses the one it has.
    {name: "es5 arrow", options: `{"mode":"es5"}`, src: "const add = (\n  a: number,\n  b: number\n): number => a + b;\n"},
    {
      name:    "es5 arrow with a comma",
      options: `{"mode":"es5"}`,
      src:     "const add = (\n  a: number,\n  b: number,\n): number => a + b;\n",
      want:    "const add = (\n  a: number,\n  b: number\n): number => a + b;\n",
    },
    {name: "es5 call", options: `{"mode":"es5"}`, src: "foo(\n  1,\n  2\n);\n"},
    {name: "es5 call with a comma", options: `{"mode":"es5"}`, src: "foo(\n  1,\n  2,\n);\n", want: "foo(\n  1,\n  2\n);\n"},
    {name: "es5 call with a comma on one line", options: `{"mode":"es5"}`, src: "call(first, second,);\n", want: "call(first, second);\n"},
    {name: "es5 new", options: `{"mode":"es5"}`, src: "const r = new Foo(\n  1,\n  2\n);\n"},
    {name: "es5 new with a comma", options: `{"mode":"es5"}`, src: "const r = new Foo(\n  1,\n  2,\n);\n", want: "const r = new Foo(\n  1,\n  2\n);\n"},
    {name: "es5 constructor", options: `{"mode":"es5"}`, src: "class Point {\n  constructor(\n    public x: number,\n    public y: number\n  ) {}\n}\n"},
    {
      name:    "es5 constructor with a comma",
      options: `{"mode":"es5"}`,
      src:     "class Point {\n  constructor(\n    public x: number,\n    public y: number,\n  ) {}\n}\n",
      want:    "class Point {\n  constructor(\n    public x: number,\n    public y: number\n  ) {}\n}\n",
    },
    {name: "es5 function expression", options: `{"mode":"es5"}`, src: "const add = function (\n  a: number,\n  b: number\n): number {\n  return a + b;\n};\n"},
    {
      name:    "es5 function expression with a comma",
      options: `{"mode":"es5"}`,
      src:     "const add = function (\n  a: number,\n  b: number,\n): number {\n  return a + b;\n};\n",
      want:    "const add = function (\n  a: number,\n  b: number\n): number {\n  return a + b;\n};\n",
    },
    {name: "es5 method", options: `{"mode":"es5"}`, src: "class Calculator {\n  add(\n    a: number,\n    b: number\n  ): number {\n    return a + b;\n  }\n}\n"},
    {
      name:    "es5 method with a comma",
      options: `{"mode":"es5"}`,
      src:     "class Calculator {\n  add(\n    a: number,\n    b: number,\n  ): number {\n    return a + b;\n  }\n}\n",
      want:    "class Calculator {\n  add(\n    a: number,\n    b: number\n  ): number {\n    return a + b;\n  }\n}\n",
    },
    {name: "es5 setter", options: `{"mode":"es5"}`, src: "class Box {\n  set value(\n    next: number\n  ) {\n    this._value = next;\n  }\n}\n"},
    {
      name:    "es5 setter with a comma",
      options: `{"mode":"es5"}`,
      src:     "class Box {\n  set value(\n    next: number,\n  ) {\n    this._value = next;\n  }\n}\n",
      want:    "class Box {\n  set value(\n    next: number\n  ) {\n    this._value = next;\n  }\n}\n",
    },

    {
      name:    "es5 signatures with a comma",
      options: `{"mode":"es5"}`,
      src:     "function f(a: 1, b: 2,) {}\ninterface I {\n  m(a: 1, b: 2,): void;\n  (a: 1, b: 2,): void;\n  new (a: 1, b: 2,): I;\n}\ntype F = (a: 1, b: 2,) => void;\ntype G = new (a: 1, b: 2,) => I;\nclass C {\n  get v(this: C,) {\n    return 1;\n  }\n}\n",
      want:    "function f(a: 1, b: 2) {}\ninterface I {\n  m(a: 1, b: 2): void;\n  (a: 1, b: 2): void;\n  new (a: 1, b: 2): I;\n}\ntype F = (a: 1, b: 2) => void;\ntype G = new (a: 1, b: 2) => I;\nclass C {\n  get v(this: C) {\n    return 1;\n  }\n}\n",
    },

    // "none" removes every comma, also around a comment.
    {
      name:    "none of the other lists",
      options: `{"mode":"none"}`,
      src:     "import { a, b, } from \"m\";\nexport { a, b, };\nenum E { A, B, }\ntype T = [A, B,];\nfunction f<A, B,>() {}\nconst g = <T,>(x: T) => x;\n",
      want:    "import { a, b } from \"m\";\nexport { a, b };\nenum E { A, B }\ntype T = [A, B];\nfunction f<A, B>() {}\nconst g = <T>(x: T) => x;\n",
    },
    {
      name:    "none of the type parameters in tsx",
      ext:     ".tsx",
      options: `{"mode":"none"}`,
      src:     "const f = <T,>(x: T) => x;\nconst g = <T extends object,>(x: T) => x;\nconst h = <T, U,>(x: T, y: U) => x;\nfunction i<T,>(x: T) {}\n",
      want:    "const f = <T,>(x: T) => x;\nconst g = <T extends object>(x: T) => x;\nconst h = <T, U>(x: T, y: U) => x;\nfunction i<T>(x: T) {}\n",
    },
    // Without the comma the compiler reports TS7060 for these two extensions
    // (#2959).
    {
      name:    "none of the type parameters in mts",
      ext:     ".mts",
      options: `{"mode":"none"}`,
      src:     "const f = <T,>(x: T) => x;\nconst g = <T extends object,>(x: T) => x;\nconst h = <T, U,>(x: T, y: U) => x;\nfunction i<T,>(x: T) {}\n",
      want:    "const f = <T,>(x: T) => x;\nconst g = <T extends object>(x: T) => x;\nconst h = <T, U>(x: T, y: U) => x;\nfunction i<T>(x: T) {}\n",
    },
    {name: "none of a lone type parameter in cts", ext: ".cts", options: `{"mode":"none"}`, src: "const f = <T,>(x: T) => x;\nconst g = <T = string,>(x: T) => x;\n"},
    {
      name:    "none behind comments",
      options: `{"mode":"none"}`,
      src:     "f(a /* one */ , b // two\n  , c /* three */ /* four */,);\n",
      want:    "f(a /* one */ , b // two\n  , c /* three */ /* four */);\n",
    },
    {
      name:    "none behind a line comment",
      options: `{"mode":"none"}`,
      src:     "f(\n  a // one\n  ,\n);\n",
      want:    "f(\n  a // one\n  \n);\n",
    },
    {
      name:    "none",
      options: `{"mode":"none"}`,
      src:     "const xs = [\n  1,\n  2,\n];\nconst obj = {\n  a: 1,\n  b: 2,\n};\n",
      want:    "const xs = [\n  1,\n  2\n];\nconst obj = {\n  a: 1,\n  b: 2\n};\n",
    },
    {name: "none on one line", options: `{"mode":"none"}`, src: "const values = [first, second,];\n", want: "const values = [first, second];\n"},
    {name: "none without a comma", options: `{"mode":"none"}`, src: "const values = [first, second];\n"},
    {
      name:    "none before a comment",
      options: `{"mode":"none"}`,
      src:     "const xs = [\n  1,\n  2, // trailing\n];\n",
      want:    "const xs = [\n  1,\n  2 // trailing\n];\n",
    },
  })
}
