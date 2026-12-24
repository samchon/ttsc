package driver_test

import (
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverRewriteLexicalCallSites Verifies which text of an output is a
// registered call, and where that call ends.
//
// A string, comment, regex or longer name can spell a call without being one,
// and an argument can hold a parenthesis that does not close the list. Each
// form stands alone here, so one defect cannot hide behind another.
//
//  1. Place one inert or distinct call-shaped expression before the live call.
//  2. Give the live call one argument form that could end it too early or late.
//  3. Require the complete output below the marker.
//
// @evidence contracts/testing.md#behavioral-verification applyRewrites patches each authored output, and the whole result is compared.
// @evidence contracts/testing.md#independent-expectations Each expected text is the authored input with the replacement written in by hand; no parser or rewriter computes it.
// @evidence contracts/testing.md#distinguishing-cases Quoted, commented, regex and template decoys, another receiver and longer ASCII, BMP and astral names stand before the call; regex, division, comments, quotes and nested templates stand inside it, with a statement after it; one call spans lines through a namespace, and one keeps its arguments.
// @evidence contracts/testing.md#execution-ownership This Go unit gives authored text to the rewrite owner in process. It loads no Program and reads no file.
func TestDriverRewriteLexicalCallSites(t *testing.T) {
  consuming := driver.Rewrite{RootName: "plugin", Method: "make", Replacement: "42", ConsumeParens: true}
  for _, test := range []struct{ name, prefix string }{
    {"double-string", `const data = "plugin.make()"; `},
    {"single-string", `const data = 'plugin.make()'; `},
    {"escaped-string", `const data = "\"plugin.make(\""; `},
    {"line-comment", "// plugin.make()\n"},
    {"block-comment", "/* plugin.make() */ "},
    {"template-text", "const data = `plugin.make()`; "},
    {"regex-return", "function data() { return /plugin.make()/; } "},
    {"regex-class", "const data = /[plugin.make()]/; "},
    {"receiver", "holder.plugin.make(); "},
    {"longer-identifier", "notplugin.make(); "},
    {"unicode-identifier", "橘plugin.make(); "},
    {"astral-identifier", "𝒜plugin.make(); "},
  } {
    t.Run(test.name, func(t *testing.T) {
      input := test.prefix + "const value = plugin.make();"
      expected := driver.RewriteSentinel + "\n" + test.prefix + "const value = 42;"
      got, err := rewriteTextForTest(input, consuming)
      if err != nil || got != expected {
        t.Fatalf("rewrite = %q err=%v; want %q", got, err, expected)
      }
    })
  }
  namespaced, callee := consuming, consuming
  namespaced.Namespaces = []string{"ns"}
  callee.ConsumeParens = false
  for _, test := range []struct {
    name            string
    rewrite         driver.Rewrite
    input, expected string
  }{
    {"template-expression", consuming, "const value = `plugin.make() ${plugin.make()}`;", "const value = `plugin.make() ${42}`;"},
    {"nested-template-regex", consuming, "const value = plugin.make(`x${/}/.test('}') ? `nested ${/\\)/.source}` : ''}`); next();", "const value = 42; next();"},
    {"nested-template", consuming, "const value = plugin.make(`a${`b${1}`}c`); next();", "const value = 42; next();"},
    {"template-quote", consuming, "const value = plugin.make(`a${\")\"}c`); next();", "const value = 42; next();"},
    {"template-object", consuming, "const value = plugin.make(`a${ {b: `)`}.b }c`); next();", "const value = 42; next();"},
    {"property-trivia", consuming, "const value = plugin /* root */ . /* method */ make /* call */ ();", "const value = 42;"},
    {"regex-argument", consuming, `const value = plugin.make(/\)/, "ok)"); next();`, "const value = 42; next();"},
    {"division-argument", consuming, "const value = plugin.make(total / divisor, 2); next();", "const value = 42; next();"},
    {"block-comment-argument", consuming, "const value = plugin.make(1 /* ) */, 2); next();", "const value = 42; next();"},
    {"line-comment-argument", consuming, "const value = plugin.make(\n  1, // )\n  2\n); next();", "const value = 42; next();"},
    {"namespace-lines", namespaced, "const value = plugin.make(plugin.ns\n  .make(1)); next();", "const value = plugin.make(42); next();"},
    {"callee-only", callee, `const value = plugin.make("kept"); next();`, `const value = 42("kept"); next();`},
  } {
    t.Run(test.name, func(t *testing.T) {
      got, err := rewriteTextForTest(test.input, test.rewrite)
      expected := driver.RewriteSentinel + "\n" + test.expected
      if err != nil || got != expected {
        t.Fatalf("rewrite = %q err=%v; want %q", got, err, expected)
      }
    })
  }
}
