package driver_test

import (
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverRewriteScannerEdgeBranches Verifies the rewriter refuses an output
// it cannot patch, and says why.
//
// The parser recovers from broken text, and a call range of a recovered tree
// is a guess. A call that is not there must not pass silently either, because
// the plugin's call would then reach the runtime.
//
//  1. Give the rewriter malformed outputs, and outputs without the call.
//  2. Require no output, and the reason that fits each.
//  3. Require a long output to be cut after 400 bytes in the message.
//
// @evidence contracts/testing.md#behavioral-verification applyRewrites returns no output and an error whose text is checked for each authored output.
// @evidence contracts/testing.md#independent-expectations Missing delimiters and a line break inside a literal are invalid JavaScript by its grammar; the expected call name comes from the descriptor, and the preview from the authored text.
// @evidence contracts/testing.md#distinguishing-cases An open call, string, template, substitution, comment and regex are malformed; another namespace, only a longer name and a text above the preview limit are valid but lack the call.
// @evidence contracts/testing.md#execution-ownership This Go unit gives authored text to the rewrite owner in process. It loads no Program and reads no file.
func TestDriverRewriteScannerEdgeBranches(t *testing.T) {
  rewrite := driver.Rewrite{RootName: "plugin", Method: "make", Replacement: "replacement", ConsumeParens: true}
  namespaced := rewrite
  namespaced.Namespaces = []string{"ns", "deep"}
  long := strings.Repeat("x", 450)
  const invalid = "invalid emitted JavaScript"
  for _, test := range []struct {
    input   string
    rewrite driver.Rewrite
    reason  string
  }{
    {"plugin.make(", rewrite, invalid},
    {`const value = plugin.make("input";`, rewrite, invalid},
    {`plugin.make("unterminated)`, rewrite, invalid},
    {"plugin.make(\"line\nbreak\")", rewrite, invalid},
    {"plugin.make(`unterminated)", rewrite, invalid},
    {"plugin.make(`value ${1)", rewrite, invalid},
    {"plugin.make(/* unterminated", rewrite, invalid},
    {"plugin.make(/unterminated", rewrite, invalid},
    {"plugin.make(/line\nbreak/)", rewrite, invalid},
    {"plugin.make();", namespaced, "could not locate plugin.ns.deep.make(…) call in /rewrite.js"},
    {"notplugin.make();", rewrite, "could not locate plugin.make(…) call in /rewrite.js"},
    {long, rewrite, `preview: "` + long[:400] + `…"`},
  } {
    t.Run(test.input, func(t *testing.T) {
      got, err := rewriteTextForTest(test.input, test.rewrite)
      if got != "" || err == nil || !strings.Contains(err.Error(), test.reason) {
        t.Fatalf("refusal: got=%q err=%v, want %q", got, err, test.reason)
      }
    })
  }
}
