package linthost

import (
  "path/filepath"
  "sync/atomic"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// TestLSPHintsLoadTheProgramOnlyForAPublisher verifies that lsp-hints builds a
// Program when a declared rule publishes hints, and none otherwise.
//
// A corpus is what a project rule found in the Program, so a publisher needs the
// load. Most projects declare none, and paid a parse and a bind for an empty
// answer before the verb asked the config first.
//
//  1. Count the compiler hosts that the loads of this process create.
//  2. Ask for the hints under a rule that publishes none, under a publisher that
//     is off, and under one that warns.
//  3. Ask with the publisher for a tsconfig that does not exist.
//
// @evidence contracts/testing.md#behavioral-verification The verb runs over a project on disk, and its exit code, its streams and the number of its Program loads are compared.
// @evidence contracts/testing.md#independent-expectations The severities decide which row may load. An empty corpus is the literal text of an empty array.
// @evidence contracts/testing.md#distinguishing-cases The publisher differs only in its severity between a row that loads and one that does not. A verb that always loads fails the first two rows, and one that never loads fails the third. A missing tsconfig is the compiler's to report, so it leaves an empty corpus and no failure of the verb.
// @evidence contracts/testing.md#execution-ownership The verb runs in this Go process on a temporary project, and the count is that of this test alone.
func TestLSPHintsLoadTheProgramOnlyForAPublisher(t *testing.T) {
  var loads atomic.Int32
  useProcess(t, &lintProcess{wrapHost: func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
    loads.Add(1)
    return shareFixtureLibraries(host)
  }})
  const empty = "[]\n"
  for _, row := range []struct {
    name     string
    rules    map[string]string
    tsconfig string
    loads    bool
    empty    bool
  }{
    {name: "a rule without hints", rules: map[string]string{"no-var": "error"}, empty: true},
    {name: "a publisher that is off", rules: map[string]string{"jsdoc/check-tag-names": "off"}, empty: true},
    {name: "a publisher", rules: map[string]string{"jsdoc/check-tag-names": "warn"}, loads: true},
    {name: "a publisher without a tsconfig", rules: map[string]string{"jsdoc/check-tag-names": "warn"}, tsconfig: "missing.json", empty: true},
  } {
    root := seedLintProject(t, "/** Public value. */\nexport const value = 1;\n")
    seedLintRules(t, root, row.rules)
    args := []string{"lsp-hints", "--cwd", root, "--plugins-json", lintManifest(t)}
    if row.tsconfig != "" {
      args = append(args, "--tsconfig", filepath.Join(root, row.tsconfig))
    }
    loads.Store(0)
    code, stdout, stderr := runCommand(t, args)
    if code != 0 || stderr != "" {
      t.Errorf("%s: code=%d stdout=%q stderr=%q", row.name, code, stdout, stderr)
    }
    if (stdout == empty) != row.empty {
      t.Errorf("%s: the corpus is %.80q", row.name, stdout)
    }
    if got := loads.Load(); (got > 0) != row.loads {
      t.Errorf("%s: %d loads", row.name, got)
    }
  }
}
