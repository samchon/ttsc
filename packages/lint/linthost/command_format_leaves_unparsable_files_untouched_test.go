package linthost

import (
  "bytes"
  "io"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// breakingFormatRule gives a file a syntax error once another rule has
// terminated its statement, so in the second pass. From another file it drops a
// comment, and in a third it panics.
type breakingFormatRule struct{}

func init() { publicrule.Register(breakingFormatRule{}) }

func (breakingFormatRule) Name() string   { return "test/breaking-format" }
func (breakingFormatRule) IsFormat() bool { return true }
func (breakingFormatRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (breakingFormatRule) Check(ctx *publicrule.Context, node *shimast.Node) {
  text := ctx.File.Text()
  if strings.HasPrefix(text, "const panics") {
    panic("no such node")
  }
  if strings.HasPrefix(text, "const broken") && strings.HasSuffix(text, ";\n") {
    ctx.ReportRangeFix(0, 0, "open", publicrule.TextEdit{Pos: 0, End: 0, Text: "("})
  }
  if at := strings.Index(text, "/* lost */"); at >= 0 {
    end := at + len("/* lost */")
    ctx.ReportRangeFix(at, end, "drop", publicrule.TextEdit{Pos: at, End: end})
  }
}

// TestCommandFormatLeavesUnparsableFilesUntouched verifies a file with a syntax
// error keeps its text, because its tree is the parser's guess and an edit
// computed from it can destroy what the user wrote.
//
//  1. Drop each token of every statement in the syntax corpus, and cut the
//     statement off before that token and inside of a literal. Add tokens without
//     an end.
//  2. Where that leaves an error, require the same text without a walk. Where it
//     leaves other valid syntax, require every remaining token.
//  3. Let a rule's own edit make the error, or drop a comment, and require the
//     original text and a report. A contributor's rule may drop it. Let a rule
//     panic, and require the edits of the other rules.
//  4. Publish the three files. Require exit code 2 and a report that names each,
//     in the editor too.
//
// @evidence contracts/testing.md#behavioral-verification The command's per-file formatter decides the text, and its outcome gives the exit code and the report.
// @evidence contracts/testing.md#independent-expectations The source is the expectation. The compiler's own parser decides which texts hold an error.
// @evidence contracts/testing.md#distinguishing-cases Every kind of syntax is broken at every token. Both populations have a floor, so a parser that accepts or rejects everything fails. TestFormatPreservesEverySyntax shows the same statements change while they are whole.
// @evidence contracts/testing.md#execution-ownership Everything stays in memory.
func TestCommandFormatLeavesUnparsableFilesUntouched(t *testing.T) {
  memoryFormatter := func(format map[string]any) fileFormatter {
    rules, err := parseExternalConfigStore(map[string]any{"format": format}, "/project")
    if err != nil {
      t.Fatal(err)
    }
    return newMemoryFormatter(t, rules, "/project")
  }
  formatter := memoryFormatter(map[string]any{})
  everyToken := func(t *testing.T, formatter fileFormatter) {
    broken, valid := 0, 0
    check := func(path, text string) {
      before := parseSourceText(t, path, text)
      result := formatter.format(before)
      if len(before.Diagnostics()) != 0 {
        broken++
        if result.text != text || result.walks != 0 || result.edits != 0 {
          t.Errorf("an unparsable file was edited\nsource %q\ngot    %q", text, result.text)
        }
        return
      }
      valid++
      if result.unsettled != nil || result.corrupted != nil || len(result.failures) != 0 {
        t.Errorf("unsettled=%+v corrupted=%+v failures=%s\nsource %q\ngot    %q",
          result.unsettled, result.corrupted, ruleFailureReport(result.failures), text, result.text)
        return
      }
      if again := formatter.format(parseSourceText(t, path, result.text)); again.text != result.text {
        t.Errorf("a second format changed the text\nsource %q\nfirst  %q\nsecond %q", text, result.text, again.text)
      }
    }
    for _, ext := range []string{".ts", ".tsx"} {
      for _, text := range unfinishedTokens(ext) {
        check("/project/main"+ext, text)
      }
    }
    for _, source := range formatSyntaxCorpus() {
      path := "/project/main" + source.ext
      pieces := syntaxPieces(t, source)
      if len(pieces) > 1 {
        pieces = pieces[1:]
      }
      for _, piece := range pieces {
        for _, text := range brokenTexts(t, path, piece) {
          check(path, text)
        }
      }
    }
    if broken < 1000 || valid < 1000 {
      t.Errorf("%d broken and %d valid texts do not cover the corpus", broken, valid)
    }
  }
  t.Run("every token", func(t *testing.T) { everyToken(t, formatter) })
  t.Run("every token without semicolons", func(t *testing.T) {
    everyToken(t, memoryFormatter(map[string]any{"semi": false, "trailingComma": "none", "arrowParens": "avoid", "printWidth": 20}))
  })

  conflict := "<<<<<<< HEAD\nconst a = 'x'\n=======\nconst a = 'y'\n>>>>>>> other\n"
  file := parseSourceText(t, "/project/conflict.ts", conflict)
  unparsed := formatter.format(file)
  if unparsed.text != conflict || unparsed.walks != 0 || unparsed.edits != 0 {
    t.Errorf("conflict markers: %+v, want the text untouched and no walk", unparsed)
  }
  // The cascade over a contributor's rules drops the edits of such a file.
  whole := parseSourceText(t, "/project/whole.ts", "const a = 'x'\n")
  if kept := parsedFormatFindings([]*Finding{{File: file}, {File: whole}}); len(kept) != 1 || kept[0].File != whole {
    t.Errorf("the cascade keeps %d findings, want the one of the whole file", len(kept))
  }

  name := breakingFormatRule{}.Name()
  rules, err := collectConfigStore(map[string]any{
    "format": map[string]any{}, "rules": map[string]any{name: "error"},
  }, "/project", "")
  if err != nil {
    t.Fatal(err)
  }
  engine, err := newFormatEngine(rules, "/project")
  if err != nil {
    t.Fatal(err)
  }
  breaking := fileFormatter{engine: engine, currentDirectory: "/project", cycle: &cycleMemo{}}
  const source = "const broken = 1\n"
  corrupted := breaking.format(parseSourceText(t, "/project/broken.ts", source))
  if corrupted.text != source || corrupted.edits != 0 || corrupted.unsettled != nil || corrupted.corrupted == nil {
    t.Fatalf("a rule that breaks its file: %+v, want the original text", corrupted)
  }

  // The same rule may take a comment away as a contributor's, not as a built-in.
  const commented = "const kept = 1 /* lost */\n"
  if taken := breaking.format(parseSourceText(t, "/project/kept.ts", commented)); taken.corrupted != nil || strings.Contains(taken.text, "lost") {
    t.Errorf("a contributor's rule that drops a comment: %+v, want its edit", taken)
  }
  builtIn, err := newFormatEngine(rules, "/project")
  if err != nil {
    t.Fatal(err)
  }
  builtIn.hasContributorFileRules = false
  damaged := fileFormatter{engine: builtIn, currentDirectory: "/project", cycle: &cycleMemo{}}.format(parseSourceText(t, "/project/kept.ts", commented))
  if damaged.text != commented || damaged.edits != 0 || damaged.corrupted == nil {
    t.Fatalf("a rule that drops a comment: %+v, want the original text", damaged)
  }
  const lost = " changed what it says: text 4 was \"/* lost */\" and became nothing; the file was left as it was\n"
  if got := damaged.corrupted.report(); !strings.HasPrefix(got, "@ttsc/lint: formatting /project/kept.ts with [") ||
    !strings.Contains(got, name) || !strings.HasSuffix(got, lost) {
    t.Errorf("the report is %q, want the file, the rule and %q", got, lost)
  }

  // A rule that panics takes no other rule's edits with it.
  const panics = "const panics = 1\n"
  panicked := breaking.format(parseSourceText(t, "/project/panics.ts", panics))
  if panicked.text != "const panics = 1;\n" || len(panicked.failures) != 1 {
    t.Fatalf("a rule that panics: %+v, want the edits of the others and one failure", panicked)
  }
  // A lint rule that shares the cascade fails the check, not the format.
  if failures := formatRuleFailures([]*Finding{{Rule: "no-var", engineFailure: true}, {Rule: name}}); len(failures) != 0 {
    t.Errorf("%d failures of the format, want none", len(failures))
  }
  taken := sourceStore{replace: func(string, string, string) (bool, error) { return true, nil }}
  outcome, _ := breaking.publish(taken, []formattedSource{unparsed, corrupted, panicked})
  if len(outcome.unparsed) == 0 || len(outcome.corrupted) != 1 || len(outcome.failures) != 1 {
    t.Fatalf("published %+v, want each kind of file", outcome)
  }
  // The editor gets the edits and the same report.
  var editor bytes.Buffer
  edit, code := lspFormatText(&lspCommandOptions{cwd: "/project", uri: "file:///project/panics.ts", stderr: &editor}, "/project/panics.ts", panics, engine)
  if code != 0 || edit == nil || editor.String() != ruleFailureReport(panicked.failures) {
    t.Errorf("the editor got code %d, edit %+v and %q", code, edit, editor.String())
  }

  // Each kind of file alone fails the command.
  for _, alone := range []formatOutcome{{unparsed: outcome.unparsed}, {corrupted: outcome.corrupted}, {failures: outcome.failures}} {
    if code := alone.report(&subcommandOpts{cwd: "/project"}, io.Discard, io.Discard); code != 2 {
      t.Errorf("code=%d, want 2 for %+v", code, alone)
    }
  }
  var stdout, stderr bytes.Buffer
  if code := outcome.report(&subcommandOpts{cwd: "/project", verbose: true}, &stdout, &stderr); code != 2 || stdout.Len() != 0 {
    t.Errorf("code=%d stdout=%q, want 2 and no output", code, stdout.String())
  }
  for _, text := range []string{
    "conflict.ts",
    "@ttsc/lint: formatting " + absoluteProjectPath("/project", "/project/broken.ts") + " with [" + name + "] gave it a syntax error; the file was left as it was\n",
    "@ttsc/lint: /project/panics.ts: Rule \"" + name + "\" panicked while checking this node: no such node.",
  } {
    if !strings.Contains(stderr.String(), text) {
      t.Errorf("the report lacks %q: %q", text, stderr.String())
    }
  }
}
