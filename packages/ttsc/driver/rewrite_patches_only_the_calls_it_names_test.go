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
// registered rewrite replaces, and which output belongs to a source.
//
// A rewrite names a call by its source spelling, and the emitter renames
// imports. A wrong match puts one call's code in place of another, and a missed
// one leaves the plugin's call in the output.
//
//  1. Parse each case's sources and register one rewrite of `p.run` per
//     replacement on the first of them.
//  2. Apply them to the case's output.
//  3. Require the authored text below the marker, the output as it was, or a
//     refusal that names the roots it tried.
//
// @evidence contracts/testing.md#behavioral-verification The production rewriter patches authored outputs with the compiler's own parser.
// @evidence contracts/testing.md#independent-expectations Each expected text is authored from the call's meaning in JavaScript and the emitter's import shapes.
// @evidence contracts/testing.md#distinguishing-cases An optional call or access stands before a plain one, a removed inner call before a kept one, and each ambiguous source or binding beside a single one.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over authored text. It loads no Program and reads no file.
func TestRewritePatchesOnlyTheCallsItNames(t *testing.T) {
  t.Parallel()
  const ambient = "declare const p: any;\n"
  for _, c := range []struct {
    name string
    // sources holds more registered source names than the first, index.ts.
    sources      []string
    source       string
    output       string
    text         string
    replacements []string
    // want is the text below the marker, and reason the refusal. Neither means
    // that the output is not this source's.
    want, reason string
  }{
    {name: "a plain call", source: ambient, text: "p.run(1);\n", replacements: []string{"A"}, want: "A;\n"},
    {name: "an optional call first", source: ambient, text: "p.run?.(1);\np.run(2);\n", replacements: []string{"A"}, want: "p.run?.(1);\nA;\n"},
    {name: "an optional access first", source: ambient, text: "p?.run(1);\np.run(2);\n", replacements: []string{"A"}, want: "p?.run(1);\nA;\n"},
    {name: "a call inside a removed one", source: ambient, text: "p.run(p.run(1));\np.run(2);\n", replacements: []string{"A", "B"}, want: "A;\nB;\n"},
    {name: "JSX around a call", source: ambient, output: "index.jsx", text: "f(<b>{p.run(1)}</b>);\n", replacements: []string{"A"}, want: "f(<b>{A}</b>);\n"},
    {name: "two sources of one output", sources: []string{"index.tsx"}, source: ambient, text: "p.run(1);\n", replacements: []string{"A"}},
    {name: "an output whose name only ends alike", source: ambient, output: "myindex.js", text: "p.run(1);\n", replacements: []string{"A"}},
    {
      name: "a retained default import", source: "import p from \"m\";\n",
      text: "import p from \"m\";\np.run(1);\n", replacements: []string{"A"}, want: "import p from \"m\";\nA;\n",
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
  } {
    rewrites := NewRewriteSet()
    for index, name := range append([]string{"index.ts"}, c.sources...) {
      file := parser.ParseSourceFile(ast.SourceFileParseOptions{FileName: tspath.RootedFilePathFromAbsolute("/work/src/" + name)}, c.source, core.ScriptKindTS)
      for _, replacement := range c.replacements {
        if index != 0 {
          replacement = "other"
        }
        rewrites.Add(Rewrite{File: file, RootName: "p", Method: "run", Replacement: replacement, ConsumeParens: true})
      }
    }
    output := c.output
    if output == "" {
      output = "index.js"
    }
    want := c.text
    if c.want != "" {
      want = RewriteSentinel + "\n" + c.want
    } else if c.reason != "" {
      want = ""
    }
    text, err := applyRewrites("/work/dist/"+output, c.text, rewrites, map[string]int{})
    if text != want || (err != nil) != (c.reason != "") || err != nil && !strings.Contains(err.Error(), c.reason) {
      t.Errorf("%s: %q, %v, want %q and %q", c.name, text, err, want, c.reason)
    }
  }
}
