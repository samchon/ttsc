package linthost

import (
  "encoding/json"
  "fmt"
  "path/filepath"
  "strings"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

var lspChannelRules = map[string]*fixtureFileRule{
  "overlay": declareFileRule(projectResultFileRuleTestDouble{name: "lsp-channel/overlay", scope: publicrule.FileCacheAST}),
  "copy":    declareFileRule(projectResultFileRuleTestDouble{name: "lsp-channel/copy"}),
}

// TestLSPCommandsOpenTheProjectOfTheChannel verifies that the LSP verbs load the
// project that the private channels of the launcher name.
//
// A launcher can run on a generated config outside of the project. One channel
// then names the config the user wrote, which is the project, and another holds
// the text of a generated one. A fix command that ignored the first took the
// folder of the generated config for the project, and did not find the document
// in its copy.
//
//  1. Extend the tsconfig of a project from a generated one in another folder.
//  2. Name the tsconfig of the project as its owner, and fix the document on the
//     overlay and on the copy.
//  3. Break the channel that holds a generated text, and send every verb.
//
// @evidence contracts/testing.md#behavioral-verification The production verbs return the edit of the document, and with a broken channel the asserted code and message.
// @evidence contracts/testing.md#independent-expectations The edit is authored in the rule of this test, and the refusal names the channel that the test broke.
// @evidence contracts/testing.md#distinguishing-cases A rule with a cache scope and one without separate the load of the overlay from the one of the copy. Every verb that loads a Program is a row of the broken channel.
// @evidence contracts/testing.md#execution-ownership The test sets the variables of its own process while it runs alone. The verbs run in this process on temporary projects.
func TestLSPCommandsOpenTheProjectOfTheChannel(t *testing.T) {
  runAlone(t)
  const source = "export const value = 1;\n"
  root := seedLintProject(t, source)
  document := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  owner := filepath.Join(root, "tsconfig.json")
  generated := filepath.Join(t.TempDir(), "tsconfig.json")
  writeFile(t, generated, fmt.Sprintf(`{"extends": %q}`, filepath.ToSlash(owner)))
  arguments, err := json.Marshal([]string{document})
  if err != nil {
    t.Fatal(err)
  }
  for _, rule := range lspChannelRules {
    rule.checks(t, func(ctx *publicrule.Context) {
      if !strings.HasPrefix(ctx.File.Text(), "// head\n") {
        ctx.ReportRangeFix(0, 6, "head", publicrule.TextEdit{Pos: 0, End: 0, Text: "// head\n"})
      }
    })
  }
  run := func(verb ...string) (int, string, string) {
    var stdout, stderr strings.Builder
    code := fixtureProcess.runWithIO(append(verb, "--cwd", root, "--plugins-json", lintManifestWithConfig(t, map[string]any{
      "configFile": filepath.Join(root, "lint.config.json"),
    })), strings.NewReader(""), &stdout, &stderr)
    return code, stdout.String(), stderr.String()
  }
  fix := []string{"lsp-execute-command", "--command", commandLintFixAll, "--arguments-json", string(arguments)}

  t.Setenv(semanticConfigPathEnv, owner)
  for place, rule := range lspChannelRules {
    seedLintRules(t, root, map[string]string{rule.name: "error"})
    code, stdout, stderr := run(append(fix, "--tsconfig", generated)...)
    var edit lspWorkspaceEdit
    if code != 0 || stderr != "" || json.Unmarshal([]byte(stdout), &edit) != nil || len(edit.Changes[document]) == 0 {
      t.Errorf("a fix on the %s of a generated config: code=%d stdout=%q stderr=%q", place, code, stdout, stderr)
      continue
    }
    if got := applyLSPWorkspaceEditForTest(t, source, edit.Changes[document]); got != "// head\n"+source {
      t.Errorf("a fix on the %s of a generated config gives %q", place, got)
    }
  }

  t.Setenv(semanticConfigPathEnv, "")
  t.Setenv("TTSC_PRIVATE_CONFIG_OVERLAY", "{")
  for place, rule := range lspChannelRules {
    seedLintRules(t, root, map[string]string{rule.name: "error"})
    for name, verb := range map[string][]string{
      "diagnostics":         {"lsp-diagnostics", "--uri", document},
      "project diagnostics": {"lsp-project-diagnostics"},
      "fix":                 fix,
    } {
      code, stdout, stderr := run(verb...)
      if code != 2 || stdout != "" || !strings.HasPrefix(stderr, "@ttsc/lint: private config overlay: ") {
        t.Errorf("%s for the %s with a broken channel: code=%d stdout=%q stderr=%q", name, place, code, stdout, stderr)
      }
    }
  }
}
