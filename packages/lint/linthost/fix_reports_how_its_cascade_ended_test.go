package linthost

import (
  "fmt"
  "path/filepath"
  "strings"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

var fixEndRule = declareFileRule(projectResultFileRuleTestDouble{name: "fix-end/toggle", scope: publicrule.FileCacheAST})

// TestFixReportsHowItsCascadeEnded verifies the status and the output of a fix
// that settles, one that has nothing to do and one that never ends.
//
// A faulty fixer whose finding is a warning leaves no error behind, so only the
// status tells a script that the files are not in their final form.
//
//  1. Settle one edit with and without --verbose, then run again over the
//     settled file.
//  2. Let a fixer undo its own edit. Require status 2, the message, and the
//     warning that still stands.
//
// @evidence contracts/testing.md#behavioral-verification Runs the in-process fix command over one project and reads its status, both streams and the file.
// @evidence contracts/testing.md#independent-expectations One authored edit settles, and ten passes of a toggle return the first text.
// @evidence contracts/testing.md#distinguishing-cases A verbose and a quiet run, an edit and none, and a settled and an endless cascade of the same severity differ in one property each.
// @evidence contracts/testing.md#execution-ownership Calls the command in the test process. Successful parse reuse belongs to TestFixCascadeUpdatesOneProgram.
func TestFixReportsHowItsCascadeEnded(t *testing.T) {
  // 5 becomes 6 once, and 0 and 1 replace each other.
  successor := map[byte]string{'5': "6", '0': "1", '1': "0"}
  at := len("export const x = ")
  fixEndRule.checks(t, func(ctx *publicrule.Context) {
    if next, ok := successor[ctx.File.Text()[at]]; ok {
      ctx.ReportRangeFix(at, at+1, "another digit", publicrule.TextEdit{Pos: at, End: at + 1, Text: next})
    }
  })
  root := t.TempDir()
  main := filepath.Join(root, "main.ts")
  writeFile(t, filepath.Join(root, "tsconfig.json"),
    `{"compilerOptions":{"target":"ES2022","lib":["es5"],"types":[],"skipLibCheck":true,"module":"commonjs"},"files":["main.ts"]}`)
  seedLintRules(t, root, map[string]string{fixEndRule.name: "warning"})
  for _, row := range []struct {
    before, after string
    verbose       bool
    code          int
    stdout        string
    // stderr is what the error stream names, and empty for nothing.
    stderr []string
  }{
    {before: "5", after: "6", verbose: true, stdout: "@ttsc/lint: fixed=1 edits\n"},
    {before: "5", after: "6"},
    {before: "6", after: "6", verbose: true},
    {
      before: "0", after: "0", verbose: true, code: 2,
      stderr: []string{"@ttsc/lint: fix cascade did not converge after 10 passes;", "another digit"},
    },
  } {
    t.Run(fmt.Sprintf("%s verbose=%t", row.before, row.verbose), func(t *testing.T) {
      writeFile(t, main, "export const x = "+row.before+";\n")
      args := []string{"fix", "--cwd", root, "--plugins-json", lintManifest(t)}
      if row.verbose {
        args = append(args, "--verbose")
      }
      code, stdout, stderr := runCommand(t, args)
      if code != row.code || stdout != row.stdout || (len(row.stderr) == 0 && stderr != "") {
        t.Errorf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
      }
      for _, part := range row.stderr {
        if strings.Count(stderr, part) != 1 {
          t.Errorf("stderr %q does not name %q once", stderr, part)
        }
      }
      assertFileText(t, main, "export const x = "+row.after+";\n")
    })
  }
}
