package linthost

import (
  "path/filepath"
  "testing"
)

// TestCommandFormatReflowsBesideDecisionFreeDeclarations verifies that a
// same-line binding without its own width decision does not keep an overlong
// initializer from reflowing.
//
// Shared lines abstain because two width decisions there can reverse each
// other between passes. A binding with no reflow target makes no decision.
//
//  1. Seed long calls beside plain bindings before and after them on one line.
//  2. Run the native format command twice and require clean exits.
//  3. Compare the entire file with the wrapped calls after each run.
//
// @evidence contracts/testing.md#behavioral-verification Invokes the Go format command twice with default settings and checks the exit code, both output streams and the file after each invocation.
// @evidence contracts/testing.md#independent-expectations Each authored line exceeds 80 columns only through its call, and the neighboring bindings hold a number and a string literal, which print-width never reflows. The expected file wraps one argument per line and keeps each neighbor in place.
// @evidence contracts/testing.md#distinguishing-cases A plain binding precedes one call and follows the other, covering both adjacent gaps. TestCommandFormatConvergesOnCommaSeparatedDeclarations keeps the abstention when both bindings hold calls. The second run checks byte stability.
// @evidence contracts/testing.md#execution-ownership The linthost Go unit invokes run on a temporary project with a lint manifest and JSON config.
func TestCommandFormatReflowsBesideDecisionFreeDeclarations(t *testing.T) {
  const source = `const a = 0, b = standalone("a long first argument", "a long second argument", "third");
const c = standalone("a long first argument", "a long second argument", "third"), d = "plain";
`
  const want = `const a = 0, b = standalone(
  "a long first argument",
  "a long second argument",
  "third",
);
const c = standalone(
  "a long first argument",
  "a long second argument",
  "third",
), d = "plain";
`
  root := seedLintProject(t, source)
  seedLintConfig(t, root, map[string]any{"format": map[string]any{}})
  args := []string{"format", "--cwd", root, "--plugins-json", lintManifest(t)}
  main := filepath.Join(root, "src", "main.ts")

  for pass := 1; pass <= 2; pass++ {
    code, stdout, stderr := captureCommandOutput(t, func() int { return run(args) })
    if code != 0 || stdout != "" || stderr != "" {
      t.Fatalf("pass %d: code=%d stdout=%q stderr=%q", pass, code, stdout, stderr)
    }
    assertFileText(t, main, want)
  }
}
