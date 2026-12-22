package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandTransformOutputsRequestedFile verifies transform emits one source file.
//
// Transform runs diagnostics for the whole project but returns only the
// requested JavaScript output. This branch is how plugin hosts ask the sidecar
// for a single rewritten file over stdout.
//
//  1. Create a clean project whose one source has each output extension. The
//     project of a TSX source preserves JSX.
//  2. Run transform with --file pointing at that source.
//  3. Assert stdout contains the emitted JavaScript for the requested file.
//
// @evidence contracts/testing.md#behavioral-verification Actual transform selects the authored source and returns its JavaScript on stdout with zero status and no stderr.
// @evidence contracts/testing.md#independent-expectations The authored export and its value one define the emitted statement: an assignment in a CommonJS module, and the export itself in the ES module that .mts always is.
// @evidence contracts/testing.md#distinguishing-cases The four sources have a .js, .jsx, .mjs and .cjs output. Dot segments in the path belong to another case, and unrelated outputs are not claimed.
// @evidence contracts/testing.md#execution-ownership Real command dispatch, in-process project diagnostics and compiler target emit execute in the shared Go process, without an installed CLI, native plugin producer or external compiler process.
func TestCommandTransformOutputsRequestedFile(t *testing.T) {
  commonJS := "exports.value = 1;"
  for file, emitted := range map[string]string{
    "main.ts": commonJS, "main.tsx": commonJS, "main.cts": commonJS,
    // The extension states an ES module, whatever the project's module kind is.
    "main.mts": "export const value = 1;",
  } {
    t.Run(file, func(t *testing.T) {
      root := seedLintProjectFile(t, file, "export const value = 1;\n")
      seedLintRules(t, root, map[string]string{"no-var": "off"})
      code, stdout, stderr := runCommand(t, []string{
        "transform",
        "--cwd", root,
        "--file", filepath.Join(root, "src", file),
        "--plugins-json", lintManifest(t),
      })
      if code != 0 || stderr != "" || !strings.Contains(stdout, emitted) {
        t.Fatalf("transform mismatch: code=%d stdout=%q stderr=%q", code, stdout, stderr)
      }
    })
  }
}
