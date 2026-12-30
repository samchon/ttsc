package linthost

import (
  "path/filepath"
  "testing"
)

// TestCommandFixUnicornPreventAbbreviationsReparsesAndIsIdempotent verifies
// that a second run of the fix command changes nothing.
//
// The first run writes `{ idx: index }`. A second run that took the kept key
// for a binding would change the file on every run.
//
//  1. Write a project with `idx` and a shorthand property that reads it.
//  2. Run the fix command twice.
//  3. Compare the file with the authored output after each run.
//
// @evidence contracts/testing.md#behavioral-verification Each of two in-process fix calls returns zero with empty streams and writes the complete authored index declaration/idx:index shorthand output.
// @evidence contracts/testing.md#independent-expectations The authored full literal renames the idx binding to index while retaining the public object key idx and all remaining bytes. Comparing it after each invocation establishes first-call correctness separately from second-call stability.
// @evidence contracts/testing.md#distinguishing-cases idx declaration and shorthand become index/idx:index and remain stable on the second command pass.
// @evidence contracts/testing.md#execution-ownership This single discoverable Go unit entry runs two real fix invocations, checker-backed binding analysis and disk reads/writes on one isolated authored project; no dynamic subcases, installed consumer, native producer or product child runs.
func TestCommandFixUnicornPreventAbbreviationsReparsesAndIsIdempotent(t *testing.T) {
  root := seedLintProject(t, "const idx = 0;\nconsole.log({ idx });\n")
  seedLintRules(t, root, map[string]string{unicornPreventAbbreviationsRuleName: "error"})
  for pass := 1; pass <= 2; pass++ {
    code, stdout, stderr := runCommand(t, []string{"fix", "--cwd", root, "--plugins-json", lintManifest(t)})
    if code != 0 || stdout != "" || stderr != "" {
      t.Fatalf("fix pass %d mismatch: code=%d stdout=%q stderr=%q", pass, code, stdout, stderr)
    }
    assertFileText(t, filepath.Join(root, "src", "main.ts"), "const index = 0;\nconsole.log({ idx: index });\n")
  }
}
