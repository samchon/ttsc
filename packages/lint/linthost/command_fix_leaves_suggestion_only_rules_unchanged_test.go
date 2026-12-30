package linthost

import (
  "io"
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandFixLeavesSuggestionOnlyRulesUnchanged verifies the disk-writing
// CLI keeps both upstream suggestions out of its automatic cascade while still
// reporting their diagnostics.
//
// The command acknowledges that complete report, or the launcher checks the
// whole project again only to find the same errors (#2486). A fix that never
// loaded the project acknowledges nothing.
//
//  1. Fix a project with one finding of each rule, and compare the output and
//     the untouched source.
//  2. Require one receipt behind the last finding.
//  3. Fix a project whose tsconfig is missing, and require no receipt.
//
// @evidence contracts/testing.md#behavioral-verification Actual runFixWithIO reports both await-thenable and ban-ts-comment errors with status two and empty stdout while preserving every original source byte instead of applying suggestion-only choices automatically.
// @evidence contracts/testing.md#independent-expectations Authored error-free ts-ignore target and await of a number independently trigger the two configured rules; original complete source bytes establish the required no-autofix outcome separately from rendered diagnostics.
// @evidence contracts/testing.md#distinguishing-cases Two distinct suggestion-only producers must both remain reported and untouched, contrasting with automatic cascades in the sibling fix unit; configured error severity prevents silence from satisfying preservation.
// @evidence contracts/testing.md#execution-ownership Real in-process command, checker-dependent rules and temporary file reads execute together without building native contributor sources, installing a consumer or invoking a CLI child.
func TestCommandFixLeavesSuggestionOnlyRulesUnchanged(t *testing.T) {
  runAlone(t)
  const token = "authored-completion-token"
  t.Setenv("TTSC_DIAGNOSTICS_COMPLETION_TOKEN", token)
  source := `// @ts-ignore: the next line is intentionally error-free
const value: number = 1;
async function main(): Promise<void> {
  await value;
}
void main();
`
  root := seedLintProject(t, source)
  seedLintRules(t, root, map[string]string{
    "typescript/await-thenable": "error",
    "typescript/ban-ts-comment": "error",
  })

  code, stdout, stderr := captureCommandOutput(t, func(stdout, stderr io.Writer) int {
    return fixtureProcess.runFixWithIO([]string{
      "--cwd", root,
      "--plugins-json", lintManifest(t),
    }, stdout, stderr)
  })
  if code != 2 || stdout != "" {
    t.Errorf("runFixWithIO mismatch: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  for _, ruleName := range []string{"typescript/await-thenable", "typescript/ban-ts-comment"} {
    if !strings.Contains(stderr, "["+ruleName+"]") {
      t.Errorf("missing %s diagnostic:\n%s", ruleName, stderr)
    }
  }
  assertFileText(t, filepath.Join(root, "src", "main.ts"), source)
  // The receipt follows the last finding of the report it stands for.
  if at := strings.Index(stderr, token); strings.Count(stderr, token) != 1 || at < strings.LastIndex(stderr, "[typescript/") {
    t.Errorf("a complete report needs one receipt after it:\n%s", stderr)
  }

  code, _, stderr = captureCommandOutput(t, func(stdout, stderr io.Writer) int {
    return fixtureProcess.runFixWithIO([]string{
      "--cwd", root,
      "--tsconfig", "missing.json",
      "--plugins-json", lintManifest(t),
    }, stdout, stderr)
  })
  if code != 2 || strings.Contains(stderr, token) {
    t.Fatalf("a fix that loaded no Program reported none: code=%d\n%s", code, stderr)
  }
}
