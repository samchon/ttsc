package linthost

import (
  "encoding/json"
  "errors"
  "io"
  "path/filepath"
  "slices"
  "strings"
  "testing"
  "testing/iotest"
)

// closedOutput is the stream of a host that went away.
type closedOutput struct{}

func (closedOutput) Write([]byte) (int, error) { return 0, errors.New("the host went away") }

// TestLSPCommandsRefuseWhatTheyCannotServe verifies that every LSP verb ends a
// request it cannot serve with the documented code and a message that names the
// cause.
//
// The editor host turns a verb that ends with an answer into diagnostics,
// actions or an edit. A refusal that looked like an empty answer would clear the
// findings of a document, or tell the user that nothing is left to fix.
//
//  1. Create one project beside a source that its tsconfig does not select.
//  2. Send every verb each malformed flag and payload, each URI that names no
//     file and each argument list that names no document.
//  3. Send every verb to a host that went away, and one to a host that stops
//     while it sends a document.
//  4. Call each exported verb with a flag it does not have.
//
// @evidence contracts/testing.md#behavioral-verification The production verbs answer each refused request with the asserted code, message and an empty stdout.
// @evidence contracts/testing.md#independent-expectations The verbs document the codes 2 for a request they cannot serve and 3 for output they cannot write, and each message names the value authored here.
// @evidence contracts/testing.md#distinguishing-cases A payload is refused by every verb, a URI by each verb that takes one, and an argument by the command that reads it. The served requests are owned by the tests of each verb.
// @evidence contracts/testing.md#execution-ownership Command dispatch, config loading and the compiler run in this Go process on an owned temporary project. No editor or installed host starts. The exported verbs write their refusal to the streams of this process.
func TestLSPCommandsRefuseWhatTheyCannotServe(t *testing.T) {
  const source = "var legacy = 1;\nJSON.stringify(legacy);\n"
  root := seedLintProject(t, source)
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  writeFile(t, filepath.Join(root, "options.config.json"), `{"rules": {"no-param-reassign": ["error", {"props": "yes"}]}}`)
  beside := filepath.Join(root, "src", "beside.ts")
  writeFile(t, beside, source)
  document := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  arguments := func(values ...any) string {
    text, err := json.Marshal(values)
    if err != nil {
      t.Fatal(err)
    }
    return "--arguments-json=" + string(text)
  }
  selection := lspSuggestionSelection{
    Rule: "no-var", Message: "message", Title: "title",
    SourceHash: lspSourceHash(source), Fingerprint: lspSourceHash("fingerprint"),
  }

  verbs := map[string][]string{
    "diagnostics":         {"lsp-diagnostics", "--uri", document},
    "project diagnostics": {"lsp-project-diagnostics"},
    "code actions":        {"lsp-code-actions", "--uri", document, "--range-json", `{"start":{"line":0,"character":0},"end":{"line":0,"character":1}}`},
    "fix all":             {"lsp-execute-command", "--command", commandLintFixAll, arguments(document)},
    "format":              {"lsp-execute-command", "--command", commandFormatDocument, arguments(document)},
    "format unsaved":      {"lsp-execute-command", "--content-stdin", "--command", commandFormatDocument, arguments(document)},
    "suggestion":          {"lsp-execute-command", "--command", commandLintApplySuggestion, arguments(document, selection)},
  }
  every := sortedVerbs(verbs)
  commands := []string{"fix all", "format", "format unsaved", "suggestion"}
  project := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  type refusal struct {
    name  string
    verbs []string
    // argument comes after the ones every request has, so it decides.
    argument string
    want     string
  }
  refusals := []refusal{
    {"an unknown flag", every, "--nowhere", "flag provided but not defined: -nowhere"},
    {"a project context that is no JSON", every, "--project-context-json={", "@ttsc/lint: invalid --project-context-json: "},
    {"a manifest that is no JSON", every, "--plugins-json={", "@ttsc/lint: invalid --plugins-json: "},
    {"an option the rule does not have", every, "--plugins-json=" + lintManifestWithConfig(t, map[string]any{"configFile": "options.config.json"}), `@ttsc/lint: invalid options for rule "no-param-reassign": `},
    {"no document", []string{"diagnostics", "code actions"}, "--uri=", "@ttsc/lint: lsp command requires --uri"},
    {"an unknown command", commands, "--command=ttsc.nowhere", `@ttsc/lint lsp-execute-command: unknown command "ttsc.nowhere"`},
    {"no arguments", commands, "--arguments-json=", "@ttsc/lint lsp-execute-command: missing URI argument"},
    {"an empty list of arguments", commands, arguments(), "@ttsc/lint lsp-execute-command: missing URI argument"},
    {"arguments that are no JSON", commands, "--arguments-json=[", "@ttsc/lint lsp-execute-command: invalid arguments JSON: "},
    {"a document that is no text", commands, arguments(1, selection), "@ttsc/lint lsp-execute-command: first argument must be a document URI"},
    {"a blank document", commands, arguments(" ", selection), "@ttsc/lint lsp-execute-command: first argument must be a document URI"},
    {"no selection", []string{"suggestion"}, arguments(document), "@ttsc/lint lsp-execute-command: missing suggestion selection argument"},
    {"a selection that is no object", []string{"suggestion"}, arguments(document, 1), "@ttsc/lint lsp-execute-command: invalid suggestion selection: "},
    {"an empty selection", []string{"suggestion"}, arguments(document, lspSuggestionSelection{}), "@ttsc/lint lsp-execute-command: invalid suggestion selection\n"},
    {"a document that is not there", []string{"fix all", "format"}, arguments(lintTestFileURI(t, filepath.Join(root, "src", "gone.ts"))), "@ttsc/lint: cannot read "},
    {"a document no config selects", []string{"fix all"}, arguments(lintTestFileURI(t, beside)), " is not in the program"},
  }
  for _, uri := range []struct{ name, text, want string }{
    {"a document of another scheme", "http://localhost/main.ts", "@ttsc/lint: expected file URI, got "},
    {"a malformed URI", "file://%zz/main.ts", "@ttsc/lint: invalid file URI "},
    {"a URI without a path", "file://", "@ttsc/lint: empty file URI path: "},
  } {
    refusals = append(refusals,
      refusal{uri.name, []string{"diagnostics", "code actions"}, "--uri=" + uri.text, uri.want},
      refusal{uri.name, commands, arguments(uri.text, selection), uri.want},
    )
  }
  for _, refused := range refusals {
    for _, verb := range refused.verbs {
      code, stdout, stderr := runCommandWithStdin(t, source, append(append(slices.Clone(verbs[verb]), project...), refused.argument))
      if code != 2 || stdout != "" || !strings.Contains(stderr, refused.want) {
        t.Errorf("%s of %s: code=%d stdout=%q, want code 2 and %q in\n%s", verb, refused.name, code, stdout, refused.want, stderr)
      }
    }
  }

  verbs["command ids"] = []string{"lsp-command-ids"}
  verbs["code action kinds"] = []string{"lsp-code-action-kinds"}
  for name, verb := range verbs {
    if len(verb) > 1 || name == "project diagnostics" {
      verb = append(slices.Clone(verb), project...)
    }
    var stderr strings.Builder
    code := fixtureProcess.runWithIO(verb, strings.NewReader(source), closedOutput{}, &stderr)
    if want := "@ttsc/lint: write JSON output: the host went away\n"; code != 3 || stderr.String() != want {
      t.Errorf("%s to a host that went away: code=%d stderr=%q, want code 3 and %q", name, code, stderr.String(), want)
    }
  }
  var stderr strings.Builder
  code := fixtureProcess.runWithIO(append(verbs["format unsaved"], project...), iotest.ErrReader(errors.New("the document broke off")), io.Discard, &stderr)
  if want := "@ttsc/lint lsp-execute-command: read --content-stdin: the document broke off\n"; code != 2 || stderr.String() != want {
    t.Errorf("a document that breaks off: code=%d stderr=%q, want code 2 and %q", code, stderr.String(), want)
  }

  for name, exported := range map[string]func([]string) int{
    "RunLSPDiagnostics":        RunLSPDiagnostics,
    "RunLSPProjectDiagnostics": RunLSPProjectDiagnostics,
    "RunLSPCodeActions":        RunLSPCodeActions,
    "RunLSPExecuteCommand":     RunLSPExecuteCommand,
  } {
    if code := exported([]string{"--nowhere"}); code != 2 {
      t.Errorf("%s with an unknown flag ended with %d", name, code)
    }
  }
}

func sortedVerbs(verbs map[string][]string) []string {
  names := make([]string, 0, len(verbs))
  for name := range verbs {
    names = append(names, name)
  }
  slices.Sort(names)
  return names
}
