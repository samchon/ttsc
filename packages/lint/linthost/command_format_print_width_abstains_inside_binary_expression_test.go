package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestCommandFormatPrintWidthAbstainsInsideBinaryExpression verifies
// print-width preserves nested reflow targets when it cannot own their binary
// line.
//
// A call inside a binary expression otherwise makes its
// width decision in isolation. Broken calls flatten on one pass, the combined
// binary line overflows on the next, and `ttsc format` reaches its 10-pass cap.
// The standalone call is the negative twin: it must still reflow normally.
//
//  1. Seed broken calls below `||`, `??`, and `&&`, a destructuring assignment
//     target below `||`, and one long standalone call.
//  2. Run `ttsc format` twice and require both commands to exit cleanly.
//  3. Assert the binary fragments stay intact and the standalone call reflows.
//
// @evidence contracts/testing.md#behavioral-verification Runs the in-process `format` command (printWidth 40, single-threaded) twice on a file with already-broken calls inside `||`, `??` and `&&` chains, a destructuring assignment target under `||`, and one flat standalone call; each pass must exit 0 with empty output and the whole file equal to the authored text with a wrapped signature, outer disjunction and standalone call.
// @evidence contracts/testing.md#independent-expectations The expected file is an authored literal: nested calls and the destructuring assignment stay intact while the outer operator and signature break; nothing is derived from formatter output.
// @evidence contracts/testing.md#distinguishing-cases Nested calls must keep their breaks, avoiding the ten-pass non-convergence, while the standalone call (the negative twin) must still reflow; comparing the whole file on both passes also detects drift on the second run.
// @evidence contracts/testing.md#execution-ownership In-process Go unit: calls run with the format subcommand twice against a temp-dir project and JSON config; no child process, built binary or installed consumer.
func TestCommandFormatPrintWidthAbstainsInsideBinaryExpression(t *testing.T) {
  binaryFragments := "  return isSync(\n" +
    "    value,\n" +
    "  ) || isLazy(\n" +
    "    value,\n" +
    "  ) || isStatic(\n" +
    "    value,\n" +
    "  );\n" +
    "}\n" +
    "const nullable = primary(\n" +
    "  value,\n" +
    ") ?? fallback(\n" +
    "  value,\n" +
    ");\n" +
    "const enabled = isReady(\n" +
    "  value,\n" +
    ") && isAllowed(\n" +
    "  value,\n" +
    ");\n"
  source := "export function isStrategy(value: unknown): boolean {\n" + binaryFragments +
    "([alphaValue, ...remainingValues] = sourceValues) || fallbackValue;\n" +
    "const formatted = standalone(\"alpha\", \"bravo\", \"charlie\");\n"
  want := "export function isStrategy(\n  value: unknown,\n): boolean {\n" + binaryFragments +
    "([alphaValue, ...remainingValues] = sourceValues) ||\n  fallbackValue;\n" +
    "const formatted = standalone(\n" +
    "  \"alpha\",\n" +
    "  \"bravo\",\n" +
    "  \"charlie\",\n" +
    ");\n"
  root := seedLintProject(t, source)
  seedLintConfig(t, root, map[string]any{
    "format": map[string]any{"printWidth": 40},
  })
  main := filepath.Join(root, "src", "main.ts")

  for pass := 1; pass <= 2; pass++ {
    code, stdout, stderr := runCommand(t, []string{
      "format",
      "--cwd", root,
      "--plugins-json", lintManifest(t),
      "--single-threaded",
    })
    if code != 0 || stdout != "" || stderr != "" {
      t.Fatalf("pass %d: format command mismatch: code=%d stdout=%q stderr=%q",
        pass, code, stdout, stderr)
    }
    got, err := os.ReadFile(main)
    if err != nil {
      t.Fatalf("pass %d: ReadFile: %v", pass, err)
    }
    if string(got) != want {
      t.Fatalf("pass %d: reformatted source mismatch:\nwant %q\ngot  %q",
        pass, want, string(got))
    }
  }
}
