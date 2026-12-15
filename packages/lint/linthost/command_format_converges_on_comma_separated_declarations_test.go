package linthost

import (
  "path/filepath"
  "testing"
)

// TestCommandFormatConvergesOnCommaSeparatedDeclarations verifies default
// formatting preserves a shared declaration and reflows independent calls.
//
//  1. Seed the shared const from #1993 and long calls in independent declarations.
//  2. Run the native format command twice and require clean exits.
//  3. Compare the entire file with the expected bytes after each run.
//
// @evidence contracts/testing.md#behavioral-verification Invokes the Go format command twice with default settings and checks the exit code, both output streams and the file after each invocation.
// @evidence contracts/testing.md#independent-expectations The expected file preserves the same-line bindings. Each long initializer on its own line exceeds 80 columns and wraps one argument per line.
// @evidence contracts/testing.md#distinguishing-cases The shared declaration detects cycling and changes to its bindings. A single binding and bindings separated by an existing newline rule out suppressing either case. The second run checks byte stability.
// @evidence contracts/testing.md#execution-ownership The linthost Go unit invokes run on a temporary project with a lint manifest and JSON config.
func TestCommandFormatConvergesOnCommaSeparatedDeclarations(t *testing.T) {
  const shared = `declare function normal(positions: number[], ids: number[]): number[];
function demo(mesh: { positions: number[] }, positions: number[], ids: number[]) {
  const a: number[] = normal(mesh.positions, ids), b: number[] = normal(positions, ids);
}
`
  const source = shared + `const independent = standalone("a long first argument", "a long second argument", "third");
const first = standalone("a long first argument", "a long second argument", "third"),
  second = 0;
`
  const want = `declare function normal(positions: number[], ids: number[]): number[];
function demo(
  mesh: { positions: number[] },
  positions: number[],
  ids: number[],
) {
  const a: number[] = normal(mesh.positions, ids), b: number[] = normal(positions, ids);
}
const independent = standalone(
  "a long first argument",
  "a long second argument",
  "third",
);
const first = standalone(
  "a long first argument",
  "a long second argument",
  "third",
),
  second = 0;
`
  root := seedLintProject(t, source)
  seedLintConfig(t, root, map[string]any{"format": map[string]any{}})
  args := []string{"format", "--cwd", root, "--plugins-json", lintManifest(t)}
  main := filepath.Join(root, "src", "main.ts")

  for pass := 1; pass <= 2; pass++ {
    code, stdout, stderr := runCommand(t, args)
    if code != 0 || stdout != "" || stderr != "" {
      t.Fatalf("pass %d: code=%d stdout=%q stderr=%q", pass, code, stdout, stderr)
    }
    assertFileText(t, main, want)
  }
}
