package driver

import (
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/parser"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestRewritePatchesOnlyTheCallsItNames verifies which call of an output each
// registered rewrite replaces.
//
// A rewrite names a call by its source spelling, and the emitter renames
// imports. A wrong match puts one call's code in place of another, and a missed
// one leaves the plugin's call in the output.
//
//  1. Parse each case's source and register one rewrite per replacement, of
//     `p.run` unless the case names other calls.
//  2. Apply them to the case's output.
//  3. Require the authored text below the marker, or a refusal that names the
//     roots it tried and spends no rewrite.
//  4. Apply the spent rewrites once more: the text stays as it is.
//
// @evidence contracts/testing.md#behavioral-verification The production rewriter patches authored outputs with the compiler's own parser.
// @evidence contracts/testing.md#independent-expectations Each expected text is authored from the call's meaning in JavaScript and the emitter's import shapes.
// @evidence contracts/testing.md#distinguishing-cases An optional call or access stands before a plain one, a removed inner call before a kept one, an ambiguous binding beside a single one, another module's binding beside the import's, a wrapped or computed require beside a plain one, and calls of one root that differ in method or namespace.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over authored text. It loads no Program and reads no file.
func TestRewritePatchesOnlyTheCallsItNames(t *testing.T) {
  t.Parallel()
  const ambient = "declare const p: any;\n"
  for _, c := range []struct {
    name         string
    source       string
    output       string
    text         string
    replacements []string
    // calls are the calls below the root, `run` each unless given.
    calls []string
    // want is the text below the marker, and reason the refusal.
    want, reason string
  }{
    {name: "a plain call", source: ambient, text: "p.run(1);\n", replacements: []string{"A"}, want: "A;\n"},
    {name: "an optional call first", source: ambient, text: "p.run?.(1);\np.run(2);\n", replacements: []string{"A"}, want: "p.run?.(1);\nA;\n"},
    {name: "an optional access first", source: ambient, text: "p?.run(1);\np.run(2);\n", replacements: []string{"A"}, want: "p?.run(1);\nA;\n"},
    {name: "a call inside a removed one", source: ambient, text: "p.run(p.run(1));\np.run(2);\n", replacements: []string{"A", "B"}, want: "A;\nB;\n"},
    {name: "JSX around a call", source: ambient, output: "index.jsx", text: "f(<b>{p.run(1)}</b>);\n", replacements: []string{"A"}, want: "f(<b>{A}</b>);\n"},
    {name: "a CommonJS output", source: ambient, output: "index.cjs", text: "p.run(1);\n", replacements: []string{"A"}, want: "A;\n"},
    {name: "an ES module output", source: ambient, output: "index.mjs", text: "p.run(1);\n", replacements: []string{"A"}, want: "A;\n"},
    {
      name: "a retained default import", source: "import p from \"m\";\n",
      text: "import p from \"m\";\np.run(1);\n", replacements: []string{"A"}, want: "import p from \"m\";\nA;\n",
    },
    {
      name: "a retained namespace import", source: "import * as p from \"m\";\n",
      text: "import \"side\";\nimport q from f();\nimport * as p from \"m\";\np.run(1);\n", replacements: []string{"A"},
      want: "import \"side\";\nimport q from f();\nimport * as p from \"m\";\nA;\n",
    },
    {
      name: "another namespace of the same module", source: "import * as p from \"m\";\n",
      text:         "const other = __importStar(require(\"m\"));\nconst p_1 = __importStar(require(\"m\"));\nother.run(1);\np_1.run(2);\n",
      replacements: []string{"A"},
      want:         "const other = __importStar(require(\"m\"));\nconst p_1 = __importStar(require(\"m\"));\nother.run(1);\nA;\n",
    },
    {
      name: "a default beside a namespace", source: "import p from \"m\";\n",
      text:         "const p_1 = __importDefault(require(\"m\"));\nconst p_2 = __importStar(require(\"m\"));\np_2.default.run(1);\np_1.default.run(2);\n",
      replacements: []string{"A"},
      want:         "const p_1 = __importDefault(require(\"m\"));\nconst p_2 = __importStar(require(\"m\"));\np_2.default.run(1);\nA;\n",
    },
    {
      name: "two defaults", source: "import p from \"m\";\n",
      text:         "const p_1 = __importDefault(require(\"m\"));\nconst p_2 = __importDefault(require(\"m\"));\np_1.default.run(1);\n",
      replacements: []string{"A"}, reason: "tried roots [p]",
    },
    {
      name: "an import assignment", source: "import p = require(\"m\");\n",
      text: "const p = require(\"m\");\np.run(1);\n", replacements: []string{"A"}, want: "const p = require(\"m\");\nA;\n",
    },
    {
      name: "another default whose name continues the root's", source: "import p from \"m\";\n",
      text:         "const p_x = __importDefault(require(\"m\"));\nconst p_1 = __importDefault(require(\"m\"));\np_x.default.run(1);\np_1.default.run(2);\n",
      replacements: []string{"A"},
      want:         "const p_x = __importDefault(require(\"m\"));\nconst p_1 = __importDefault(require(\"m\"));\np_x.default.run(1);\nA;\n",
    },
    {
      name: "the same root of another module", source: "import p from \"m\";\n",
      text:         "const p_1 = __importDefault(require(\"other\"));\nconst p_2 = __importDefault(require(\"m\"));\np_1.default.run(1);\np_2.default.run(2);\n",
      replacements: []string{"A"},
      want:         "const p_1 = __importDefault(require(\"other\"));\nconst p_2 = __importDefault(require(\"m\"));\np_1.default.run(1);\nA;\n",
    },
    {
      name: "a namespace without its helper, twice", source: "import * as p from \"m\";\n",
      text:         "const p_1 = require(\"m\");\nconst p_2 = require(\"m\");\np_1.run(1);\n",
      replacements: []string{"A"}, reason: "tried roots [p]",
    },
    {
      name: "a require in parentheses", source: "import p from \"m\";\n",
      text:         "const p_1 = (__importDefault)((require(\"m\")));\np_1.default.run(1);\n",
      replacements: []string{"A"},
      want:         "const p_1 = (__importDefault)((require(\"m\")));\nA;\n",
    },
    {
      name: "helpers of no import", source: "import p from \"m\";\n",
      text:         "const p_1 = __importDefault(f(\"m\"));\nconst p_2 = require(m);\nconst p_3 = f()(require(\"m\"));\nconst p_4 = __importDefault(require(\"m\"));\np_1.default.run(1);\np_4.default.run(2);\n",
      replacements: []string{"A"},
      want:         "const p_1 = __importDefault(f(\"m\"));\nconst p_2 = require(m);\nconst p_3 = f()(require(\"m\"));\nconst p_4 = __importDefault(require(\"m\"));\np_1.default.run(1);\nA;\n",
    },
    {
      name: "other imports before the root's", source: "import \"side\";\nimport q = N.q;\nimport other = require(\"m\");\nimport p = require(\"m\");\n",
      text:         "const other = require(\"m\");\nconst p = require(\"m\");\nother.run(1);\np.run(2);\n",
      replacements: []string{"A"},
      want:         "const other = require(\"m\");\nconst p = require(\"m\");\nother.run(1);\nA;\n",
    },
    {
      name: "a private member of the same path", source: ambient,
      text:         "class C { #run() { p.#run(1); p.run(2); } }\n",
      replacements: []string{"A"},
      want:         "class C { #run() { p.#run(1); A; } }\n",
    },
    {
      name: "a helper of tslib", source: "import p from \"m\";\n",
      text:         "const p_1 = tslib_1.__importDefault(require(\"m\"));\np_1.default.run(1);\n",
      replacements: []string{"A"},
      want:         "const p_1 = tslib_1.__importDefault(require(\"m\"));\nA;\n",
    },
    {
      name: "a default import without a helper", source: "import p from \"m\";\n",
      text:         "const p_1 = require(\"m\");\np_1.default.run(1);\n",
      replacements: []string{"A"},
      want:         "const p_1 = require(\"m\");\nA;\n",
    },
    {
      name: "a wrapper that is no helper", source: "import p from \"m\";\n",
      text:         "const p_1 = wrap(require(\"m\"));\np_1.default.run(1);\n",
      replacements: []string{"A"}, reason: "tried roots [p]",
    },
    {name: "the default of a root that is no import", source: ambient, text: "p.default.run(1);\n", replacements: []string{"A"}, want: "A;\n"},
    {
      name: "other methods and namespaces of one root", source: ambient, calls: []string{"run", "stop", "ns.run"},
      text:         "p.run(1);\np.stop(2);\np.ns.run(3);\np.run(4);\n",
      replacements: []string{"A", "B", "C"},
      want:         "A;\nB;\nC;\np.run(4);\n",
    },
    {name: "a second call that is missing", source: ambient, text: "p.run(1);\n", replacements: []string{"A", "B"}, reason: "tried roots [p.default p]"},
  } {
    rewrites := NewRewriteSet()
    file := parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: tspath.RootedFilePathFromAbsolute("/work/src/index.ts")}, c.source, core.ScriptKindTS)
    for index, replacement := range c.replacements {
      path := []string{"run"}
      if c.calls != nil {
        path = strings.Split(c.calls[index], ".")
      }
      last := len(path) - 1
      rewrites.Add(Rewrite{File: file, RootName: "p", Namespaces: path[:last], Method: path[last], Replacement: replacement, ConsumeParens: true})
    }
    output := c.output
    if output == "" {
      output = "index.js"
    }
    want := ""
    if c.want != "" {
      want = RewriteSentinel + "\n" + c.want
    }
    cursors := map[string]int{}
    text, err := applyRewrites("/work/dist/"+output, c.text, "/work/src/index.ts", rewrites, cursors)
    if text != want || (err != nil) != (c.reason != "") || err != nil && !strings.Contains(err.Error(), c.reason) {
      t.Errorf("%s: %q, %v, want %q and %q", c.name, text, err, want, c.reason)
    }
    if err != nil {
      if len(cursors) != 0 {
        t.Errorf("%s: a refusal spent rewrites: %v", c.name, cursors)
      }
      continue
    }
    if again, err := applyRewrites("/work/dist/"+output, c.text, "/work/src/index.ts", rewrites, cursors); again != c.text || err != nil {
      t.Errorf("%s: spent rewrites patched again: %q, %v", c.name, again, err)
    }
  }
}
