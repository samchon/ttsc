package linthost

import "testing"

// TestFormatPrintWidthBreaksWhatExceedsTheWidth verifies the layout of
// objects, arrays, calls, imports, exports and conditionals, and where the heads
// of statements, signatures and operator chains break.
//
// A node that fits is printed flat, unless an object was already broken by
// hand. One that does not fit breaks into one element per line, except that a
// function or object argument at either end may hug the parentheses. The rule
// leaves a node whose comments it could not place.
//
//  1. Write each kind of node at a width it exceeds and at one it fits.
//  2. Write callbacks and nested nodes at wrong columns.
//  3. Add the nodes the rule must leave.
//  4. Run the rule alone and require the laid out text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored by hand in Prettier's layout, except that a JSX body takes no parentheses and a block stays beside its case label, as the printers document. The widths are counted on the written lines.
// @evidence contracts/testing.md#distinguishing-cases Three layouts change at exactly one column: a call with its semicolon, an object and the default width. A rest element takes no trailing comma in a target and a spread in a value does.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatPrintWidthBreaksWhatExceedsTheWidth(t *testing.T) {
  const (
    object   = "const x = { aa: 1, bb: 2, cc: 3 };\n"
    broken   = "const x = {\n  aa: 1,\n  bb: 2,\n  cc: 3,\n};\n"
    nested   = "register(\"svc\", {\n      name: \"alpha\",\n  opts: { retries: 3, timeout: 1000 },\n});\n"
    callback = "const x = run((v) => v.ok);\n"
  )
  assertFormatRuleCases(t, "format/print-width", []formatRuleCase{
    // Objects, arrays and the options.
    {name: "object", options: `{"printWidth":20}`, src: object, want: broken},
    {name: "object at the width", options: `{"printWidth":34}`, src: object},
    {name: "object under the default width", src: "const x = { a: 1 };\n"},
    {
      name: "object above the default width",
      src:  "const x = { alpha: 1, bravo: 2, charlie: 3, delta: 4, echo: 5, foxtrot: 6, golf: 7 };\n",
      want: "const x = {\n  alpha: 1,\n  bravo: 2,\n  charlie: 3,\n  delta: 4,\n  echo: 5,\n  foxtrot: 6,\n  golf: 7,\n};\n",
    },
    {name: "object of 80 columns", src: "const x = { alpha: 1, bravo: 2, charlie: 3, delta: 4, echooooo: 5, foxtrot: 6 };\n"},
    {
      name: "object of 81 columns",
      src:  "const x = { alpha: 1, bravo: 2, charlie: 3, delta: 4, echoooooo: 5, foxtrot: 6 };\n",
      want: "const x = {\n  alpha: 1,\n  bravo: 2,\n  charlie: 3,\n  delta: 4,\n  echoooooo: 5,\n  foxtrot: 6,\n};\n",
    },
    {name: "object broken by hand", src: "const x = {\n  a: 1,\n};\n"},
    {name: "broken object", options: `{"printWidth":20}`, src: broken},
    {name: "four spaces", options: `{"printWidth":20,"tabWidth":4}`, src: object, want: "const x = {\n    aa: 1,\n    bb: 2,\n    cc: 3,\n};\n"},
    {name: "tabs", options: `{"printWidth":20,"useTabs":true}`, src: object, want: "const x = {\n\taa: 1,\n\tbb: 2,\n\tcc: 3,\n};\n"},
    {
      name:    "tabs before the statement",
      options: `{"printWidth":24,"tabWidth":4,"useTabs":true}`,
      src:     "\t\tconst x = { aa: 1, bb: 2, cc: 3 };\n",
      want:    "\t\tconst x = {\n\t\t\taa: 1,\n\t\t\tbb: 2,\n\t\t\tcc: 3,\n\t\t};\n",
    },
    {name: "crlf", options: `{"printWidth":20,"endOfLine":"crlf"}`, src: object, want: "const x = {\r\n  aa: 1,\r\n  bb: 2,\r\n  cc: 3,\r\n};\n"},
    {
      name:    "object in a function",
      options: `{"printWidth":28}`,
      src:     "function f() {\n  const x = { aa: 1, bb: 2, cc: 3 };\n}\n",
      want:    "function f() {\n  const x = {\n    aa: 1,\n    bb: 2,\n    cc: 3,\n  };\n}\n",
    },
    {
      name:    "comment above the statement",
      options: `{"printWidth":20}`,
      src:     "/** doc */\nconst x = { aaaa: 1, bbbb: 2, cccc: 3 };\n",
      want:    "/** doc */\nconst x = {\n  aaaa: 1,\n  bbbb: 2,\n  cccc: 3,\n};\n",
    },
    {
      name:    "comment before the object",
      options: `{"printWidth":20}`,
      src:     "const x = /** value doc */ { aaaa: 1, bbbb: 2, cccc: 3 };\n",
      want:    "const x = /** value doc */ {\n  aaaa: 1,\n  bbbb: 2,\n  cccc: 3,\n};\n",
    },
    {name: "comment between members", options: `{"printWidth":10}`, src: "const x = { aa: 1, /* keep */ bb: 2 };\n"},
    {name: "empty object at the width", options: `{"printWidth":13}`, src: "const x = {};\n"},
    {name: "empty object", options: `{"printWidth":1}`, src: "const x = {};\n", want: "const x =\n  {};\n"},
    {name: "empty array", options: `{"printWidth":1}`, src: "const x = [];\n", want: "const x =\n  [];\n"},
    {
      name:    "array of addresses",
      options: `{"printWidth":40}`,
      src:     "const urls = [\"http://a.example.com/x\", \"http://b.example.com/y\", \"http://c.example.com/z\"];\n",
      want:    "const urls = [\n  \"http://a.example.com/x\",\n  \"http://b.example.com/y\",\n  \"http://c.example.com/z\",\n];\n",
    },
    {name: "array with a last hole", options: `{"printWidth":12}`, src: "const x = [alpha, bravo, ,];\n", want: "const x = [\n  alpha,\n  bravo,\n  ,\n];\n"},
    {name: "array with a last hole and no trailing comma", options: `{"printWidth":12,"trailingComma":"none"}`, src: "const x = [alpha, , bravo, ,];\n", want: "const x = [\n  alpha,\n  ,\n  bravo,\n  ,\n];\n"},
    {name: "blank lines around a hole", options: `{"printWidth":12}`, src: "const x = [\n  alpha,\n\n  ,\n\n  bravo,\n];\n", want: "const x = [\n  alpha,\n\n  ,\n  bravo,\n];\n"},
    {name: "holes in an argument", options: `{"printWidth":20}`, src: "run([alpha, ,], [,], bravo);\n", want: "run(\n  [alpha, ,],\n  [,],\n  bravo,\n);\n"},
    {name: "object target", src: "({\n  a,\n  b\n} = obj);\n", want: "({\n  a,\n  b,\n} = obj);\n"},
    {name: "object target with a rest", src: "({\n  ra,\n  ...rrest\n} = obj);\n"},
    {
      name:    "array target with a rest",
      options: `{"printWidth":20}`,
      src:     "[alpha, ...restItems] = sourceArray;\n",
      want:    "[\n  alpha,\n  ...restItems\n] = sourceArray;\n",
    },
    {name: "spread in a value", src: "const merged = {\n  a,\n  ...o\n};\n", want: "const merged = {\n  a,\n  ...o,\n};\n"},

    // Imports and exports.
    {
      name:    "named imports",
      options: `{"printWidth":30}`,
      src:     "import { alpha, bravo, charlie } from \"x\";\n",
      want:    "import {\n  alpha,\n  bravo,\n  charlie,\n} from \"x\";\n",
    },
    {
      name:    "named imports without a semicolon",
      options: `{"printWidth":20}`,
      src:     "import { alpha, bravo, charlie } from \"x\"\n",
      want:    "import {\n  alpha,\n  bravo,\n  charlie,\n} from \"x\"\n",
    },
    {
      name:    "default and named imports",
      options: `{"printWidth":10}`,
      src:     "import D, { alpha, bravo, charlie } from \"x\";\n",
      want:    "import D, {\n  alpha,\n  bravo,\n  charlie,\n} from \"x\";\n",
    },
    {
      name:    "imports with a keyword",
      options: `{"printWidth":20}`,
      src:     "import type { alpha, bravo } from \"x\";\nimport type E, { charlie, delta } from \"x\";\nimport defer { echo, foxtrot } from \"x\";\n",
      want:    "import type {\n  alpha,\n  bravo,\n} from \"x\";\nimport type E, {\n  charlie,\n  delta,\n} from \"x\";\nimport defer {\n  echo,\n  foxtrot,\n} from \"x\";\n",
    },
    {name: "import of nothing", options: `{"printWidth":10}`, src: "import {} from \"some-long-module\";\nimport D, {} from \"some-long-module\";\n"},
    {
      name:    "import with a commented clause",
      options: `{"printWidth":20}`,
      src:     "import type /* a */ { alpha, bravo } from \"x\";\nimport D /* b */, { charlie, delta } from \"x\";\nimport D, /* c */ { charlie, delta } from \"x\";\n",
    },
    {name: "namespace import", options: `{"printWidth":10}`, src: "import * as someVeryLongNamespaceAlias from \"x\";\n"},
    {
      name:    "named exports",
      options: `{"printWidth":20}`,
      src:     "export { alpha, bravo, charlie };\n",
      want:    "export {\n  alpha,\n  bravo,\n  charlie,\n};\n",
    },

    // Calls.
    {name: "call", options: `{"printWidth":24}`, src: "process(aaaaaa, bbbbbb, cccccc);\n", want: "process(\n  aaaaaa,\n  bbbbbb,\n  cccccc,\n);\n"},
    {name: "new", options: `{"printWidth":20}`, src: "new Foo(aaaaaa, bbbbbb, cccccc);\n", want: "new Foo(\n  aaaaaa,\n  bbbbbb,\n  cccccc,\n);\n"},
    {name: "optional call", options: `{"printWidth":20}`, src: "foo?.(aaaaaa, bbbbbb, cccccc);\n", want: "foo?.(\n  aaaaaa,\n  bbbbbb,\n  cccccc,\n);\n"},
    {
      name:    "call with type arguments",
      options: `{"printWidth":24}`,
      src:     "foo<Alpha>(aaaaaa, bbbbbb, cccccc);\n",
      want:    "foo<Alpha>(\n  aaaaaa,\n  bbbbbb,\n  cccccc,\n);\n",
    },
    {name: "semicolon past the width", options: `{"printWidth":26}`, src: callback, want: "const x = run(\n  (v) => v.ok,\n);\n"},
    {name: "semicolon at the width", options: `{"printWidth":27}`, src: callback},
    // What follows a nested node counts as well (#2953).
    {
      name:    "comma past the width",
      options: `{"printWidth":20}`,
      src:     "run([alpha, bravo1234], charlie);\n",
      want:    "run(\n  [\n    alpha,\n    bravo1234,\n  ],\n  charlie,\n);\n",
    },
    {name: "comma at the width", options: `{"printWidth":21}`, src: "run([alpha, bravo1234], charlie);\n", want: "run(\n  [alpha, bravo1234],\n  charlie,\n);\n"},
    {
      name:    "semicolon past the width in a callback",
      options: `{"printWidth":20}`,
      src:     "run(() => { call(alpha, bravo); });\n",
      want:    "run(() => {\n  call(\n    alpha,\n    bravo,\n  );\n});\n",
    },
    {name: "semicolon at the width in a callback", options: `{"printWidth":21}`, src: "run(() => { call(alpha, bravo); });\n", want: "run(() => {\n  call(alpha, bravo);\n});\n"},
    {name: "comment behind the call", options: `{"printWidth":30}`, src: "myCall(arg1, arg2, arg3); // hi\n"},
    {name: "comment behind the last argument", options: `{"printWidth":10}`, src: "foo(a, b /* tail */);\n"},
    {name: "nested object that fits", options: `{"printWidth":80}`, src: nested, want: "register(\"svc\", {\n  name: \"alpha\",\n  opts: { retries: 3, timeout: 1000 },\n});\n"},
    {
      name:    "nested object that does not fit",
      options: `{"printWidth":30}`,
      src:     nested,
      want:    "register(\"svc\", {\n  name: \"alpha\",\n  opts: {\n    retries: 3,\n    timeout: 1000,\n  },\n});\n",
    },

    // Arguments that hug the parentheses, and those that must not.
    {
      name: "last callback",
      src:  "const x = new Singleton(\n      () => {\n  doStuff();\n        return 1;\n});\n",
      want: "const x = new Singleton(() => {\n  doStuff();\n  return 1;\n});\n",
    },
    {
      name: "last callback in a function",
      src:  "function boot() {\n  const x = new Singleton(\n() => {\n          register();\n  return x;\n});\n}\n",
      want: "function boot() {\n  const x = new Singleton(() => {\n    register();\n    return x;\n  });\n}\n",
    },
    {name: "last callback with a blank line", src: "const x = new Singleton(() => {\n  setup();\n\n  teardown();\n});\n"},
    {name: "last callback with an unprinted statement", src: "const x = new Singleton(\n  () => {\n        do {\n          start();\n        } while (ready);\n  },\n);\n"},
    {name: "last arrow with an object body", options: `{"printWidth":25}`, src: "collect(\n  (item) => ({ id: item }),\n);\n", want: "collect((item) => ({\n  id: item,\n}));\n"},
    {
      name:    "last object before a long suffix",
      options: `{"printWidth":30}`,
      src:     "wrap(\n  {\n    a: 1,\n  },\n) satisfies VeryLongTypeName;\n",
      want:    "wrap({\n  a: 1,\n}) satisfies VeryLongTypeName;\n",
    },
    {
      name:    "last callback behind a wide head",
      options: `{"printWidth":30}`,
      src:     "register(alphaArg, betaArg, () => { run(); });\n",
      want:    "register(\n  alphaArg,\n  betaArg,\n  () => {\n    run();\n  },\n);\n",
    },
    {
      name:    "last object behind a callback",
      options: `{"printWidth":80,"tabWidth":2}`,
      src:     "registerHandlerForSomething(() => { doThing(); doMoreStuff(); }, { key: 1, other: 2 });\n",
      want:    "registerHandlerForSomething(\n  () => {\n    doThing();\n    doMoreStuff();\n  },\n  { key: 1, other: 2 },\n);\n",
    },
    {
      name:    "last array behind an arrow",
      options: `{"printWidth":80,"tabWidth":2}`,
      src:     "useMemo(() => computeExpensiveValueHere(), [dependencyOneHere, dependencyTwoHere]);\n",
      want:    "useMemo(\n  () => computeExpensiveValueHere(),\n  [dependencyOneHere, dependencyTwoHere],\n);\n",
    },
    {
      name:    "first callback before a name",
      options: `{"printWidth":40,"tabWidth":2}`,
      src:     "onUnmounted(() => { cleanupTheThing(); resetAll(); }, target);\n",
      want:    "onUnmounted(() => {\n  cleanupTheThing();\n  resetAll();\n}, target);\n",
    },
    {
      name:    "first callback before an array",
      options: `{"printWidth":80,"tabWidth":2}`,
      src:     "useEffect(() => { doThing(); doMoreStuffHereToOverflowTheWidthForSure(); }, [aaaa, bbbb, cccc]);\n",
      want:    "useEffect(() => {\n  doThing();\n  doMoreStuffHereToOverflowTheWidthForSure();\n}, [aaaa, bbbb, cccc]);\n",
    },
    {
      name:    "last arrow with an array body",
      options: `{"printWidth":25}`,
      src:     "collect((row) => [row.alpha, row.bravo]);\n",
      want:    "collect((row) => [\n  row.alpha,\n  row.bravo,\n]);\n",
    },
    {
      name:    "last arrow with a conditional body",
      options: `{"printWidth":40}`,
      src:     "const x = items.map((item) => item.ready ? item.alphaValue : item.bravoValue);\n",
      want:    "const x = items.map((item) =>\n  item.ready\n    ? item.alphaValue\n    : item.bravoValue,\n);\n",
    },
    {
      name:    "last arrow with a jsx body",
      ext:     ".tsx",
      options: `{"printWidth":36}`,
      src: "const a = items.map((item) => <Row alpha={item} />);\n" +
        "const b = items.map((item) => <b>{item}</b>);\n" +
        "const c = items.map((item) => <>{item}</>);\n",
      want: "const a = items.map((item) =>\n  <Row alpha={item} />,\n);\n" +
        "const b = items.map((item) =>\n  <b>{item}</b>,\n);\n" +
        "const c = items.map((item) =>\n  <>{item}</>,\n);\n",
    },
    {
      name:    "last arrow without a trailing comma",
      options: `{"trailingComma":"es5"}`,
      src:     "run(() => foo(() => { a(); }));\n",
      want:    "run(() =>\n  foo(() => {\n    a();\n  })\n);\n",
    },
    {
      name: "accessors of an object",
      src:  "const a = { get b() { return 1; } };\nconst c = { set d(v) { f(v); } };\n",
      want: "const a = {\n  get b() {\n    return 1;\n  },\n};\nconst c = {\n  set d(v) {\n    f(v);\n  },\n};\n",
    },

    // A part that keeps its written columns holds the callback behind it.
    {name: "callback behind a chain over lines", src: "items\n  .filter(a)\n  .map((x) => {\n    f(x);\n  });\n"},
    {name: "callback behind a new name over lines", src: "new ns\n  .Thing((x) => {\n    f(x);\n  });\n"},
    {name: "callback with a signature over lines", src: "run((\n  first,\n  second,\n) => { go(); });\n"},
    {name: "callback with a condition over lines", src: "run(\n  () => {\n    if (\n      ready &&\n      steady\n    ) {\n      go();\n    }\n  },\n);\n"},
    {name: "callback with a comment between clauses", src: "run(() => { switch (n) { case 1: f(); /* c */ default: g(); } });\n"},

    // The clauses of a switch inside a callback.
    {
      name: "blank lines in a switch",
      src:  "run(() => {\n  switch (n) { case 1: f();\n\n g(); break;\n\n default: h(); }\n});\n",
      want: "run(() => {\n  switch (n) {\n    case 1:\n      f();\n\n      g();\n      break;\n\n    default:\n      h();\n  }\n});\n",
    },
    {
      name: "block of a case and a statement behind it",
      src:  "run(() => {\n  switch (n) { case 1: { f(); } g(); }\n});\n",
      want: "run(() => {\n  switch (n) {\n    case 1:\n      {\n        f();\n      }\n      g();\n  }\n});\n",
    },
    {
      name: "leading semicolon in a case",
      src:  "run(() => {\n  switch (n) { case 1: if (a) { f() }\n;[1].forEach(g) }\n})\n",
      want: "run(() => {\n  switch (n) {\n    case 1:\n      if (a) {\n        f()\n      }\n      ;[1].forEach(g)\n  }\n})\n",
    },

    // Conditionals.
    {
      name: "conditional behind a callback",
      src:  "const x = run(() => { a(); }) ? b : c;\n",
      want: "const x = run(() => {\n  a();\n})\n  ? b\n  : c;\n",
    },
    {
      name:    "conditional in the first branch with four spaces",
      options: `{"printWidth":40,"tabWidth":4}`,
      src:     "const r = aaaaaaaaaa ? bbbbbbbbbb ? cccccccccc : dddddddddd : eeeeeeeeee;\n",
      want:    "const r = aaaaaaaaaa\n    ? bbbbbbbbbb\n        ? cccccccccc\n        : dddddddddd\n    : eeeeeeeeee;\n",
    },
    {name: "conditional that fits", options: `{"printWidth":40,"tabWidth":2}`, src: "const x = a ? b : c;\n"},
    {
      name:    "conditional in the last branch",
      options: `{"printWidth":40,"tabWidth":2}`,
      src:     "const x = aaaaaaaaaa ? bbbbbbbbbb : cccccccccc ? dddddddddd : eeeeeeeeee;\n",
      want:    "const x = aaaaaaaaaa\n  ? bbbbbbbbbb\n  : cccccccccc\n    ? dddddddddd\n    : eeeeeeeeee;\n",
    },
    {
      name:    "conditional in the first branch",
      options: `{"printWidth":40,"tabWidth":2}`,
      src:     "const r = aaaaaaaaaa ? bbbbbbbbbb ? cccccccccc : dddddddddd : eeeeeeeeee;\n",
      want:    "const r = aaaaaaaaaa\n  ? bbbbbbbbbb\n    ? cccccccccc\n    : dddddddddd\n  : eeeeeeeeee;\n",
    },
    {
      name:    "call in a branch",
      options: `{"printWidth":80,"tabWidth":2}`,
      src: "function f() {\n  return isArray(props)\n" +
        "    ? props.reduce((normalized, p) => ((normalized[p] = null), normalized), {} as ComponentObjectPropsOptions | ObjectEmitsOptions)\n" +
        "    : props;\n}\n",
      want: "function f() {\n  return isArray(props)\n" +
        "    ? props.reduce(\n        (normalized, p) => ((normalized[p] = null), normalized),\n        {} as ComponentObjectPropsOptions | ObjectEmitsOptions,\n      )\n" +
        "    : props;\n}\n",
    },

    // Statement heads, signatures and operators break at their tokens.
    {
      name:    "loop heads",
      options: `{"printWidth":36}`,
      src: "for (const somewhatLongItem of collectionOfItems) run();\n" +
        "for (const somewhatLongKey in collectionOfItems) run();\n" +
        "while (firstCondition && secondCondition) run();\n",
      want: "for (const somewhatLongItem of collectionOfItems)\n  run();\n" +
        "for (const somewhatLongKey in collectionOfItems)\n  run();\n" +
        "while (\n  firstCondition &&\n  secondCondition\n)\n  run();\n",
    },
    {
      name:    "else without braces",
      options: `{"printWidth":36}`,
      src:     "if (a) b(); else performLengthyOperation();\n",
      want:    "if (a) b(); else\n  performLengthyOperation();\n",
    },
    {
      name:    "call under a head without braces",
      options: `{"printWidth":36}`,
      src:     "if (ready) run(alphaValue, bravoValue, charlie);\n",
      want:    "if (ready)\n  run(alphaValue, bravoValue, charlie);\n",
    },
    {
      name:    "calls in braced bodies",
      options: `{"printWidth":40}`,
      src: "if (ready) {\n  standalone(\"alpha\", \"bravo\", \"charlie\");\n}\n" +
        "if (ready) while (ready) {\n  standalone(\"alpha\", \"bravo\", \"charlie\");\n}\n",
      want: "if (ready) {\n  standalone(\n    \"alpha\",\n    \"bravo\",\n    \"charlie\",\n  );\n}\n" +
        "if (ready) while (ready) {\n  standalone(\n    \"alpha\",\n    \"bravo\",\n    \"charlie\",\n  );\n}\n",
    },
    {
      name:    "call under do and with without braces",
      options: `{"printWidth":36}`,
      src:     "do run(alphaValue, bravoValue, charlie); while (x);\nwith (scope) run(alphaValue, bravoValue, charlie);\n",
      want:    "do\n  run(alphaValue, bravoValue, charlie); while (x);\nwith (scope)\n  run(alphaValue, bravoValue, charlie);\n",
    },
    {
      name:    "signature inside a parameter",
      options: `{"printWidth":55}`,
      src:     "function f(callback: (first: number, second: number) => void, last: number) {}\n",
      want:    "function f(\n  callback: (first: number, second: number) => void,\n  last: number\n) {}\n",
    },
    {
      name:    "return type past the width",
      options: `{"printWidth":36}`,
      src:     "interface A {\n  run(alpha: number): Promise<string>\n}\n",
      want:    "interface A {\n  run(\n    alpha: number\n  ): Promise<string>\n}\n",
    },
    {
      name:    "semicolon of a signature past the width",
      options: `{"printWidth":37}`,
      src:     "interface A {\n  run(alpha: number): Promise<string>;\n}\n",
      want:    "interface A {\n  run(\n    alpha: number\n  ): Promise<string>;\n}\n",
    },
    {name: "signature at the width", options: `{"printWidth":37}`, src: "interface A {\n  run(alpha: number): Promise<string>\n}\n"},
    {
      name:    "function type past the width",
      options: `{"printWidth":42}`,
      src:     "type F = (alpha: number) => Promise<string>;\n",
      want:    "type F = (\n  alpha: number\n) => Promise<string>;\n",
    },
    {
      name:    "arrow token past the width",
      options: `{"printWidth":35}`,
      src:     "const f = (alpha: number): string => alpha;\n",
      want:    "const f = (\n  alpha: number\n): string => alpha;\n",
    },
    {
      name:    "arrow token at the width",
      options: `{"printWidth":36}`,
      src:     "const f = (alpha: number): string => alpha;\n",
      want:    "const f = (alpha: number): string =>\n  alpha;\n",
    },
    {
      name:    "operators of two kinds",
      options: `{"printWidth":40}`,
      src:     "const ok = alphaValue + bravoValue || charlieValue;\n",
      want:    "const ok =\n  alphaValue + bravoValue ||\n  charlieValue;\n",
    },
    // TypeScript reads `a < b >` at the end of a line as type arguments of `a`.
    {name: "shift behind a shift", options: `{"printWidth":20}`, src: "const a = first << second >> third;\n", want: "const a =\n  first <<\n    second >> third;\n"},
    {name: "comparison behind a comparison", options: `{"printWidth":20}`, src: "const a = first < second > third;\n", want: "const a =\n  first <\n  second > third;\n"},
    {
      name:    "comparison behind an argument",
      options: `{"printWidth":14}`,
      src:     "run(first < second, third > fourth);\n",
      want:    "run(\n  first <\n    second,\n  third > fourth,\n);\n",
    },
    {name: "comparison alone", options: `{"printWidth":14}`, src: "a = first > second;\n", want: "a =\n  first >\n  second;\n"},
    {name: "comment behind a comparison", options: `{"printWidth":14}`, src: "const a = first < /* b */ second > third;\n"},
    {name: "comment behind an operator", options: `{"printWidth":36}`, src: "const ok = firstCondition && /* why */ secondCondition;\n"},

    // Inside a template or JSX a break would change text or layout.
    {name: "operators in a template", options: `{"printWidth":20}`, src: "const u = `/x/${alphaValue + bravoValue}`;\n"},
    {name: "signature in jsx", ext: ".tsx", options: `{"printWidth":20}`, src: "const E = <a x={(alpha: number, bravo: number) => alpha} />;\n"},
    {name: "call in a statement", options: `{"printWidth":20}`, src: "encodeURIComponent(value);\n", want: "encodeURIComponent(\n  value,\n);\n"},
    {name: "call in a template", options: `{"printWidth":20}`, src: "const u = `/x/${encodeURIComponent(value)}`;\n"},
    {
      name:    "calls in jsx",
      ext:     ".tsx",
      options: `{"printWidth":20}`,
      src:     "const E = () => <div title={encodeURIComponent(value)}>{encodeURIComponent(value)}</div>;\n",
    },
    {
      name:    "conditional and callback in jsx",
      ext:     ".tsx",
      options: `{"printWidth":40}`,
      src:     "const E = () => <div className={cond ? \"a\" : \"b\"}>{items.map((i) => <span>{i.name}</span>)}</div>;\n",
    },
  })
}
