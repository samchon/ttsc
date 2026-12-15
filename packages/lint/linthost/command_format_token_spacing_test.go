package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// Verifies that the CLI applies token spacing alongside semicolon fixes.
//
// 1. Seed extra and missing spaces and one missing semicolon.
// 2. Run the format command and compare every line with its canonical form.
//
// @evidence contracts/testing.md#behavioral-verification TestCommandFormatTokenSpacing runs the default format command on a temporary project and asserts the status, output streams and file bytes.
// @evidence contracts/testing.md#independent-expectations Authored lines require one space around binary operators and arrows, none before type colons or call parentheses, and a gap after if.
// @evidence contracts/testing.md#distinguishing-cases Extra and missing spaces require opposite edits. The semicolon checks composition with the existing rule.
// @evidence contracts/testing.md#execution-ownership The Go unit runs the CLI in process with a JSON format block.
func TestCommandFormatTokenSpacing(t *testing.T) {
  gaps := "const a   =  1;\n" +
    "const b = 1+2;\n" +
    "const c = 1===1;\n" +
    "const i : number = 1;\n" +
    "const j = (n: number)=>n*2;\n" +
    "function run(v: number) {}\n" +
    "run (1);\n" +
    "if(x > 0) run(1);\n"
  root := seedLintProject(t, "const x = 1\n"+gaps)
  seedLintConfig(t, root, map[string]any{"format": map[string]any{}})

  code, stdout, stderr := runCommand(t, []string{
    "format",
    "--cwd", root,
    "--plugins-json", lintManifest(t),
  })
  if code != 0 || stdout != "" || stderr != "" {
    t.Fatalf("format command mismatch: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  got, err := os.ReadFile(filepath.Join(root, "src", "main.ts"))
  if err != nil {
    t.Fatalf("ReadFile: %v", err)
  }
  want := "const x = 1;\nconst a = 1;\nconst b = 1 + 2;\nconst c = 1 === 1;\n" +
    "const i: number = 1;\nconst j = (n: number) => n * 2;\n" +
    "function run(v: number) {}\nrun(1);\nif (x > 0) run(1);\n"
  if string(got) != want {
    t.Fatalf(
      "unexpected token spacing:\nwant %q\ngot  %q",
      want, string(got),
    )
  }
}
