package linthost

import (
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

type alternatingFormatRule struct{}

func init() { publicrule.Register(alternatingFormatRule{}) }

func (alternatingFormatRule) Name() string   { return "test/alternating-format" }
func (alternatingFormatRule) IsFormat() bool { return true }
func (alternatingFormatRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (alternatingFormatRule) Check(ctx *publicrule.Context, node *shimast.Node) {
  if strings.HasPrefix(ctx.File.Text(), "const y = ") {
    pos := len("const y = ")
    ctx.ReportRangeFix(pos, pos, "grow", publicrule.TextEdit{Pos: pos, End: pos, Text: "1"})
    return
  }
  const pos = len("const x = ")
  if len(ctx.File.Text()) <= pos || !strings.HasPrefix(ctx.File.Text(), "const x = ") {
    return
  }
  next := "0"
  if ctx.File.Text()[pos] == '0' {
    next = "1"
  }
  ctx.ReportRangeFix(pos, pos+1, "toggle", publicrule.TextEdit{Pos: pos, End: pos + 1, Text: next})
}

// TestCommandFormatPassLimit verifies that a faulty contributor cannot keep
// formatting indefinitely or hide the file and rule behind the failure.
//
//  1. Register a rule that toggles one file and grows another.
//  2. Require a bounded failure naming the writer and verify the final bytes.
//
// @evidence contracts/testing.md#behavioral-verification Runs format with a public contributor and checks status, streams and disk after the last permitted edit.
// @evidence contracts/testing.md#independent-expectations Ten toggles restore zero and ten insertions yield eleven ones. Only the toggle repeats. The failure must identify the configured rule and main.ts, excluding the semicolon rule that settles earlier.
// @evidence contracts/testing.md#distinguishing-cases A continuing writer reaches the cap even when another rule settles. TestCommandFormatIndexedReflow covers successful convergence.
// @evidence contracts/testing.md#execution-ownership This Go unit registers a contributor before bootstrap and runs the command in process on a temporary project.
func TestCommandFormatPassLimit(t *testing.T) {
  root := seedLintProject(t, "const x = 0\n")
  growing := filepath.Join(root, "src", "growing.ts")
  writeFile(t, growing, "const y = 1;\n")
  name := alternatingFormatRule{}.Name()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"include":["src"]}`)
  seedLintConfig(t, root, map[string]any{
    "format": map[string]any{},
    "rules":  map[string]any{name: "error"},
  })
  code, stdout, stderr := runCommand(t, []string{"format", "--cwd", root, "--plugins-json", lintManifest(t)})
  if code != 2 || stdout != "" || !strings.Contains(stderr, "did not converge after 10 passes") ||
    !strings.Contains(stderr, "main.ts") || !strings.Contains(stderr, "pass 10 ["+name+"], pass 9 ["+name+"] (two-pass repeat)") || strings.Contains(stderr, "format/semi") {
    t.Fatalf("code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  if !strings.Contains(stderr, "growing.ts: pass 10 ["+name+"], pass 9 ["+name+"]\n") || strings.Count(stderr, "two-pass repeat") != 1 {
    t.Fatalf("misclassified growth: %q", stderr)
  }
  assertFileText(t, growing, "const y = 11111111111;\n")
  assertFileText(t, filepath.Join(root, "src", "main.ts"), "const x = 0;\n")
}
