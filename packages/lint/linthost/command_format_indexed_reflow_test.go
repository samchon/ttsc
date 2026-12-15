package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandFormatIndexedReflow verifies that adjacent width decisions settle
// when a receiver and its index share the last line of the receiver (#2124).
//
//  1. Start with the flat and doubly broken forms, an exact fit and a long chain.
//  2. Format twice and check every byte and the second run's edit count.
//
// @evidence contracts/testing.md#behavioral-verification The format command runs on both sides of the reported cycle in one project. Verbose output exposes a second write even if later edits undo it.
// @evidence contracts/testing.md#independent-expectations At 76 columns the two three-letter bindings overflow by one. Flattening the receiver leaves the index responsible for the break. The shorter binding fits exactly.
// @evidence contracts/testing.md#distinguishing-cases Both competing layouts must settle with one break group. The adjacent fit must stay flat. A chain longer than the pass limit must break in parallel without losing an index.
// @evidence contracts/testing.md#execution-ownership This Go unit invokes the in-process command against a temporary project with JSON options.
func TestCommandFormatIndexedReflow(t *testing.T) {
  const fit = "const ok = prepareHumanArmSweepEnds(shape)(swept)[swept.from === m ? 0 : 1];\n"
  const source = `const one = prepareHumanArmSweepEnds(shape)(swept)[swept.from === m ? 0 : 1];
const two = prepareHumanArmSweepEnds(shape)(
  swept,
)[swept.from === m
  ? 0
  : 1];
` + fit
  const want = `const one = prepareHumanArmSweepEnds(shape)(swept)[swept.from === m
  ? 0
  : 1];
const two = prepareHumanArmSweepEnds(shape)(swept)[swept.from === m
  ? 0
  : 1];
` + fit
  root := seedLintProject(t, source)
  chain := "const x = test(firstArgument)" + strings.Repeat("[test(secondArgument)]", 40) + ";\n"
  path := filepath.Join(root, "src", "chain.ts")
  writeFile(t, path, chain)
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"include":["src"]}`)
  seedLintConfig(t, root, map[string]any{"format": map[string]any{"printWidth": 76}})
  args := []string{"format", "--cwd", root, "--plugins-json", lintManifest(t), "--verbose"}
  for pass := 1; pass <= 2; pass++ {
    code, stdout, stderr := runCommand(t, args)
    if code != 0 || stderr != "" || (pass == 2 && stdout != "") {
      t.Fatalf("pass %d: code=%d stdout=%q stderr=%q", pass, code, stdout, stderr)
    }
    assertFileText(t, filepath.Join(root, "src", "main.ts"), want)
    data, err := os.ReadFile(path)
    if err != nil {
      t.Fatal(err)
    }
    flat := strings.ReplaceAll(string(data), "(\n  secondArgument,\n)", "(secondArgument)")
    flat = strings.ReplaceAll(flat, "(\n  firstArgument,\n)", "(firstArgument)")
    if flat != chain || flat == string(data) {
      t.Fatalf("unexpected chain layout: %s", data)
    }
  }
}
