package linthost

import (
  "path/filepath"
  "testing"
)

// TestCommandFormatSortExportsIsOptIn verifies that the format command loads
// the export sorter through format.sortExports and converges.
//
//  1. Run the command on a project with default formatting options.
//  2. Enable sortExports and check the reordered declarations.
//  3. Run the same command again and check that its output is stable.
//
// @evidence contracts/testing.md#behavioral-verification The command keeps declaration order with default config, moves the public alias first when configured and leaves identical bytes on its next invocation.
// @evidence contracts/testing.md#independent-expectations Literal before and after sources encode the default and explicit opt-in contracts. The local type continues to resolve by name after the move.
// @evidence contracts/testing.md#distinguishing-cases The same source and invocation distinguish default and enabled config. A repeated configured invocation independently tests convergence.
// @evidence contracts/testing.md#execution-ownership The discoverable Go unit runs the real command dispatch in one process with a temporary project and config. No host binary or external compiler is built.
func TestCommandFormatSortExportsIsOptIn(t *testing.T) {
  const local = "type Local = string;\n"
  const public = "export type Public = Local;\n"
  root := seedLintProject(t, local+public)
  path := filepath.Join(root, "src", "main.ts")
  for _, step := range []struct {
    name   string
    config map[string]any
    want   string
  }{
    {"default", map[string]any{}, local + public},
    {"enabled", map[string]any{"sortExports": true}, public + local},
    {"repeat", map[string]any{"sortExports": true}, public + local},
  } {
    t.Run(step.name, func(t *testing.T) {
      seedLintConfig(t, root, map[string]any{"format": step.config})
      code, _, stderr := captureCommandOutput(t, func() int {
        return run([]string{"format", "--cwd", root, "--plugins-json", lintManifest(t)})
      })
      if code != 0 {
        t.Fatalf("format failed: code=%d, stderr=%q", code, stderr)
      }
      assertFileText(t, path, step.want)
    })
  }
}
