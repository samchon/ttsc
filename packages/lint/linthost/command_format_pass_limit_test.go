package linthost

import (
  "bytes"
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
  if strings.HasPrefix(ctx.File.Text(), "const z = ") {
    ctx.ReportRangeFix(0, 5, "restate", publicrule.TextEdit{Pos: 0, End: 5, Text: "const"})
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
//  1. Take a rule that toggles one file and grows another.
//  2. Run it through the passes over one file and through the project cascade.
//  3. Require the last permitted text and a failure that names each writer.
//
// @evidence contracts/testing.md#behavioral-verification Both pass loops of the format command run a public contributor, and the outcome's own report gives the status and the message.
// @evidence contracts/testing.md#independent-expectations Ten toggles restore zero and ten insertions yield eleven ones. Only the toggle repeats. The failure must identify the configured rule and main.ts, excluding the semicolon rule that settles earlier.
// @evidence contracts/testing.md#distinguishing-cases A continuing writer reaches the cap even when another rule settles. TestCommandFormatIndexedReflow covers successful convergence.
// @evidence contracts/testing.md#execution-ownership The cascade reads and writes a project by contract, so two files stand in a folder the test removes. No command, build or process runs.
func TestCommandFormatPassLimit(t *testing.T) {
  root := t.TempDir()
  name := alternatingFormatRule{}.Name()
  rules, err := collectConfigStore(map[string]any{
    "format": map[string]any{},
    "rules":  map[string]any{name: "error"},
  }, root, "")
  if err != nil {
    t.Fatal(err)
  }
  engine, err := newFormatEngine(rules, root)
  if err != nil {
    t.Fatal(err)
  }
  if engine.formatsAlone() {
    t.Fatal("a contributor's rule may read more than its file")
  }
  files := []struct {
    path, src, want string
    repeats         bool
  }{
    {path: filepath.Join(root, "growing.ts"), src: "const y = 1;\n", want: "const y = 11111111111;\n"},
    {path: filepath.Join(root, "main.ts"), src: "const x = 0\n", want: "const x = 0;\n", repeats: true},
  }
  report := func(outcome formatOutcome) {
    t.Helper()
    // A host may spell the temporary folder another way.
    for i := range outcome.unsettled {
      outcome.unsettled[i].path = filepath.Base(outcome.unsettled[i].path)
    }
    var stdout, stderr bytes.Buffer
    code := outcome.report(&subcommandOpts{cwd: root}, &stdout, &stderr)
    want := "@ttsc/lint: format cascade did not converge after 10 passes\n"
    for _, file := range files {
      want += "  " + filepath.Base(file.path) + ": pass 10 [" + name + "], pass 9 [" + name + "]"
      if file.repeats {
        want += " (two-pass repeat)"
      }
      want += "\n"
    }
    if code != 2 || stdout.Len() != 0 || stderr.String() != want {
      t.Fatalf("code=%d stdout=%q stderr=%q, want %q", code, stdout.String(), stderr.String(), want)
    }
  }

  alone := formatOutcome{}
  formatter := fileFormatter{engine: engine, currentDirectory: root, cycle: &cycleMemo{}}
  for _, file := range files {
    result := formatter.format(parseSourceText(t, file.path, file.src))
    if result.text != file.want || result.walks != maxFormatPasses || result.unsettled == nil {
      t.Fatalf("%s: %+v, want text %q after %d walks", file.path, result, file.want, maxFormatPasses)
    }
    result.unsettled.path = file.path
    alone.unsettled = append(alone.unsettled, *result.unsettled)
  }
  report(alone)

  // An edit that restates the text settles it.
  const restated = "const z = 1;\n"
  if result := formatter.format(parseSourceText(t, filepath.Join(root, "restated.ts"), restated)); result.text != restated || result.walks != 1 || result.edits != 0 || result.unsettled != nil {
    t.Fatalf("an edit without a change: %+v, want the same text after one walk", result)
  }

  for _, file := range files {
    writeFile(t, file.path, file.src)
  }
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true},"files":["growing.ts","main.ts"]}`)
  var stderr bytes.Buffer
  outcome, code := formatCascade(&subcommandOpts{cwd: root, tsconfig: "tsconfig.json"}, engine, &stderr)
  if code != 0 {
    t.Fatalf("format cascade: code=%d stderr=%q", code, stderr.String())
  }
  report(outcome)
  for _, file := range files {
    assertFileText(t, file.path, file.want)
  }
}
