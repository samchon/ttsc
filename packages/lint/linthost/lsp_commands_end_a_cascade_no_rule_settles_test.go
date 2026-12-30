package linthost

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "strings"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// lspSettleRules are the same rule for each command and each place it runs in: a
// rule with a cache scope runs on an overlay, and one without on a copy.
var lspSettleRules = map[string]*fixtureFileRule{
  commandLintFixAll + " on the overlay":     declareFileRule(projectResultFileRuleTestDouble{name: "lsp-settle/overlay-lint", scope: publicrule.FileCacheAST}),
  commandLintFixAll + " on the copy":        declareFileRule(projectResultFileRuleTestDouble{name: "lsp-settle/copy-lint"}),
  commandFormatDocument + " on the overlay": declareFileRule(projectResultFileRuleTestDouble{name: "lsp-settle/overlay-format", scope: publicrule.FileCacheAST, format: true}),
  commandFormatDocument + " on the copy":    declareFileRule(projectResultFileRuleTestDouble{name: "lsp-settle/copy-format", format: true}),
}

// TestLSPCommandsEndACascadeNoRuleSettles verifies what a fix or format command
// of an editor answers when a contributed rule, or the project around it, leaves
// no result to return.
//
// The host applies whatever edit it gets to a document the user is typing in. A
// half-finished cascade must therefore return none, and say why, while a project
// that does not load is reported by the compiler already and ends in silence.
//
//  1. Run each command on the overlay and on the copy of one project.
//  2. Let its rule edit the document again in every pass, report a finding that has
//     no edit, break the document, panic, or remove the document of the copy.
//  3. Select a tsconfig that does not parse, a document that none selects, and an
//     unsaved document whose place on disk is a directory.
//  4. Require the code, the answer and the message of each, and untouched files.
//
// @evidence contracts/testing.md#behavioral-verification lsp-execute-command answers each request with the asserted code, answer and message, and the document on disk is read again.
// @evidence contracts/testing.md#independent-expectations The rule grows its text without a bound, so only the limit of ten passes ends it. Every message names what the test did.
// @evidence contracts/testing.md#distinguishing-cases Two commands on two places are separate rows. An endless rule and a lost file fail, while a finding without an edit and a config that does not parse end as null. A format rule that breaks the document or panics is named with the document of the project, and a lint rule in the same place is not.
// @evidence contracts/testing.md#execution-ownership The commands and the compiler run in this Go process on a temporary project. The rule removes a file of the copy only.
func TestLSPCommandsEndACascadeNoRuleSettles(t *testing.T) {
  runBesideOthers(t)
  const source = "export const value = 1;\n"
  root := seedLintProject(t, source)
  main := filepath.Join(root, "src", "main.ts")
  beside := filepath.Join(root, "src", "beside.ts")
  writeFile(t, beside, source)
  writeFile(t, filepath.Join(root, "malformed.json"), `{"compilerOptions": {"target": "nowhere"}, "files": ["src/main.ts"]}`)
  folder := filepath.Join(root, "src", "folder.ts")
  if err := os.Mkdir(folder, 0o755); err != nil {
    t.Fatal(err)
  }

  var check func(*publicrule.Context)
  for _, rule := range lspSettleRules {
    rule.checks(t, func(ctx *publicrule.Context) { check(ctx) })
  }
  grows := func(ctx *publicrule.Context) {
    end := len(ctx.File.Text())
    ctx.ReportRangeFix(end, end, "grows", publicrule.TextEdit{Pos: end, End: end, Text: "// again\n"})
  }
  only := func(ctx *publicrule.Context) { ctx.ReportRange(0, 6, "only a finding") }
  breaks := func(ctx *publicrule.Context) {
    ctx.ReportRangeFix(0, 0, "opens", publicrule.TextEdit{Pos: 0, End: 0, Text: "("})
  }
  panics := func(*publicrule.Context) { panic("on purpose") }
  // The user knows the document of the project and not that of the copy.
  named := filepath.Join(filepath.Base(filepath.Dir(root)), filepath.Base(root), "src", "main.ts")
  loses := func(ctx *publicrule.Context) {
    grows(ctx)
    file := filepath.FromSlash(string(ctx.File.FileName()))
    if _, own := projectRelativePath(realProjectPath(root), realProjectPath(file)); own {
      t.Errorf("the copy holds the project's own %s", file)
      return
    }
    if err := os.Remove(file); err != nil {
      t.Error(err)
    }
  }

  for place, rule := range lspSettleRules {
    command, _, copied := strings.Cut(place, " on the copy")
    command, _, _ = strings.Cut(command, " on the overlay")
    seedLintRules(t, root, map[string]string{rule.name: "error"})
    type request struct {
      name     string
      check    func(*publicrule.Context)
      document string
      extra    []string
      code     int
      want     string
    }
    requests := []request{
      {"a rule that never settles", grows, main, nil, 2, fmt.Sprintf("@ttsc/lint: LSP %s cascade did not converge after 10 passes\n", command)},
      {"a finding without an edit", only, main, nil, 0, ""},
      {"a tsconfig that does not parse", grows, main, []string{"--tsconfig=malformed.json"}, 0, ""},
      {"an absolute tsconfig that does not parse", grows, main, []string{"--tsconfig=" + filepath.Join(root, "malformed.json")}, 0, ""},
      {"a document no config selects", grows, beside, nil, 2, " is not in the program\n"},
    }
    // A lint rule that fails is a finding of the diagnostics, and a text that its
    // fix broke is dropped with them. Only this command can name a format rule.
    broken, panicked := "", ""
    if command == commandFormatDocument {
      broken = named + " with [" + rule.name + "] gave it a syntax error; the file was left as it was\n"
      panicked = named + ": Rule \"" + rule.name + "\" panicked while checking this node: on purpose."
    }
    requests = append(requests,
      request{"a rule that breaks the document", breaks, main, nil, 0, broken},
      request{"a rule that panics", panics, main, nil, 0, panicked},
    )
    if copied {
      requests = append(requests, request{"a copy that lost the document", loses, main, nil, 3, "@ttsc/lint fix: read "})
      if command == commandFormatDocument {
        requests = append(requests, request{"an unsaved document in place of a directory", grows, folder, []string{"--content-stdin"}, 2, "@ttsc/lint: seed dirty buffer "})
      }
    }
    for _, row := range requests {
      check = row.check
      arguments, err := json.Marshal([]string{lintTestFileURI(t, row.document)})
      if err != nil {
        t.Fatal(err)
      }
      code, stdout, stderr := runCommandWithStdin(t, source, append([]string{
        "lsp-execute-command", "--cwd", root, "--plugins-json", lintManifest(t),
        "--command", command, "--arguments-json", string(arguments),
      }, row.extra...))
      answer := ""
      if row.code == 0 {
        answer = "null\n"
      }
      if code != row.code || stdout != answer || (stderr == "") != (row.want == "") || !strings.Contains(stderr, row.want) {
        t.Errorf("%s, %s: code=%d stdout=%q stderr=%q, want code %d, %q and %q", place, row.name, code, stdout, stderr, row.code, answer, row.want)
      }
    }
  }
  assertFileText(t, main, source)
  assertFileText(t, beside, source)
}
