package linthost

import (
  "bytes"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// alternatingFormatRule replaces the digit of `const x = `. Two of them oppose
// each other.
type alternatingFormatRule struct{ name, from, to string }

var (
  alternatingForth = alternatingFormatRule{name: "test/alternating-format-forth", from: "0", to: "1"}
  alternatingBack  = alternatingFormatRule{name: "test/alternating-format-back", from: "1", to: "0"}
)

func init() {
  publicrule.Register(alternatingForth)
  publicrule.Register(alternatingBack)
  publicrule.Register(panickingLintRule{})
}

// panickingLintRule panics in the file breakingFormatRule panics in, but formats
// nothing.
type panickingLintRule struct{}

func (panickingLintRule) Name() string { return "test/panicking-lint" }
func (panickingLintRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (panickingLintRule) Check(ctx *publicrule.Context, node *shimast.Node) {
  if strings.HasPrefix(ctx.File.Text(), "const panics = ") {
    panic("lint")
  }
}

func (r alternatingFormatRule) Name() string { return r.name }
func (alternatingFormatRule) IsFormat() bool { return true }
func (alternatingFormatRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (r alternatingFormatRule) Check(ctx *publicrule.Context, node *shimast.Node) {
  const pos = len("const x = ")
  text := ctx.File.Text()
  switch {
  case strings.HasPrefix(text, "const x = "+r.from):
    ctx.ReportRangeFix(pos, pos+1, "toggle", publicrule.TextEdit{Pos: pos, End: pos + 1, Text: r.to})
  case r == alternatingForth && strings.HasPrefix(text, "const y = "):
    ctx.ReportRangeFix(pos, pos, "grow", publicrule.TextEdit{Pos: pos, End: pos, Text: "1"})
  case r == alternatingForth && strings.HasPrefix(text, "const z = "):
    ctx.ReportRangeFix(0, 5, "restate", publicrule.TextEdit{Pos: 0, End: 5, Text: "const"})
  }
}

// TestCommandFormatPassLimit verifies that a faulty contributor cannot keep
// formatting indefinitely or hide the file and rule behind the failure.
//
//  1. Take two rules that oppose each other in one file, one of which grows
//     another file.
//  2. Run it through the passes over one file and through the project cascade.
//  3. Require the last permitted text and a failure that names each writer. A
//     format rule that panics in a third file is reported once by the cascade,
//     and a lint rule that panics there is not.
//  4. Let a format rule break the syntax of a fourth file in every pass of the
//     cascade. Require its source and one report.
//  5. List a folder that is named like a source and a missing file, too. Require
//     a report of the folder alone.
//
// @evidence contracts/testing.md#behavioral-verification Both pass loops of the format command run a public contributor, and the outcome's own report gives the status and the message.
// @evidence contracts/testing.md#independent-expectations Ten toggles restore zero and ten insertions yield eleven ones. Only the toggle repeats, and its last two passes belong to different rules. The failure must identify each pass's rule, excluding the semicolon rule that settles earlier. An unclosed parenthesis is a syntax error by the grammar.
// @evidence contracts/testing.md#distinguishing-cases A continuing writer reaches the cap even when another rule settles, and the refused file stands beside files that the same passes write. TestCommandFormatIndexedReflow covers successful convergence.
// @evidence contracts/testing.md#execution-ownership The cascade reads and writes a project by contract, so four files stand in a folder the test removes. No command, build or process runs.
func TestCommandFormatPassLimit(t *testing.T) {
  root := t.TempDir()
  forth, back := alternatingForth.name, alternatingBack.name
  rules, err := collectConfigStore(map[string]any{
    "format": map[string]any{},
    "rules": map[string]any{
      forth: "error", back: "error", breakingFormatRule{}.Name(): "error", panickingLintRule{}.Name(): "error",
    },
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
    last            string
    repeats         bool
  }{
    {path: filepath.Join(root, "growing.ts"), src: "const y = 1;\n", want: "const y = 11111111111;\n", last: forth},
    {path: filepath.Join(root, "main.ts"), src: "const x = 0\n", want: "const x = 0;\n", last: back, repeats: true},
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
      want += "  " + filepath.Base(file.path) + ": pass 10 [" + file.last + "], pass 9 [" + forth + "]"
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
  const brokenText = "const broken = 1;\n"
  broken := filepath.Join(root, "broken.ts")
  writeFile(t, broken, brokenText)
  writeFile(t, filepath.Join(root, "panics.ts"), "const panics = 1;\n")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true},"files":["broken.ts","folder.ts","growing.ts","main.ts","missing.ts","panics.ts"]}`)
  if err := os.Mkdir(filepath.Join(root, "folder.ts"), 0o755); err != nil {
    t.Fatal(err)
  }
  var stderr bytes.Buffer
  outcome, code := formatCascade(&subcommandOpts{cwd: root, tsconfig: "tsconfig.json", process: fixtureProcess}, engine, &stderr)
  if code != 0 {
    t.Fatalf("format cascade: code=%d stderr=%q", code, stderr.String())
  }
  if len(outcome.failures) != 1 || outcome.failures[0].Rule != (breakingFormatRule{}).Name() {
    t.Errorf("the cascade reports the failures %q, want the one of the rule that panics", ruleFailureReport(outcome.failures))
  }
  if len(outcome.corrupted) != 1 || filepath.Base(outcome.corrupted[0].path) != "broken.ts" ||
    outcome.corrupted[0].damage != brokenSyntax || !slices.Equal(outcome.corrupted[0].rules, []string{breakingFormatRule{}.Name()}) {
    t.Errorf("the cascade refuses %+v, want the file that a rule breaks", outcome.corrupted)
  }
  if len(outcome.unparsed) != 0 {
    t.Errorf("the cascade left %d syntax errors", len(outcome.unparsed))
  }
  if text, err := os.ReadFile(broken); err != nil || string(text) != brokenText {
    t.Errorf("the refused file holds %q (%v), want %q", text, err, brokenText)
  }
  if len(outcome.unreadable) != 1 || !strings.Contains(outcome.unreadable[0].Error(), "folder.ts") {
    t.Errorf("the cascade cannot read %v, want the folder and not the missing file", outcome.unreadable)
  }
  outcome.failures, outcome.corrupted, outcome.unreadable = nil, nil, nil
  report(outcome)
  for _, file := range files {
    assertFileText(t, file.path, file.want)
  }
}
