package linthost

import (
  "encoding/json"
  "fmt"
  "path/filepath"
  "strings"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

var lspSuggestionRule = declareFileRule(projectResultFileRuleTestDouble{name: "lsp-suggestion/offers", scope: publicrule.FileCacheAST})

// TestLSPSuggestionIsAppliedByItsOwnWords verifies that a suggestion reaches the
// document only as the edit the user was shown.
//
// Time passes between the offer and the choice. The command runs the rule again
// and compares what it finds with the choice, so a rule, a config or a document
// that changed since cannot slip another edit under the chosen title.
//
//  1. Offer two suggestions on a finding at the end of the document, which has no
//     width, beside another finding, and ask for the actions of a cursor there,
//     of a cursor before it and of one at the other finding.
//  2. Apply the first one, and require its edit.
//  3. Change one part of the choice at a time, choose the suggestion whose edits
//     exclude each other, and save another text of the document while the rule
//     runs again. Require no edit each time.
//
// @evidence contracts/testing.md#behavioral-verification lsp-code-actions makes the choice and lsp-execute-command applies it, and the returned edit or null is compared.
// @evidence contracts/testing.md#independent-expectations The inserted text and its place are authored in the rule of this test.
// @evidence contracts/testing.md#distinguishing-cases The untouched choice returns an edit, and each changed part alone returns none. A cursor at the end is offered both suggestions, one before it neither, and one at the other finding only its own.
// @evidence contracts/testing.md#execution-ownership The commands run in this Go process on a temporary project; no editor or built host is started.
func TestLSPSuggestionIsAppliedByItsOwnWords(t *testing.T) {
  const source = "export const value = 1;\n"
  root := seedLintProject(t, source)
  seedLintRules(t, root, map[string]string{lspSuggestionRule.name: "error"})
  main := filepath.Join(root, "src", "main.ts")
  uri := lintTestFileURI(t, main)
  end := len(source)
  saves := false
  lspSuggestionRule.checks(t, func(ctx *publicrule.Context) {
    ctx.ReportRangeSuggestion(7, 12, "another finding", publicrule.Suggestion{
      Title: "Declare a variable", Edits: []publicrule.TextEdit{{Pos: 7, End: 12, Text: "let"}},
    })
    ctx.ReportRangeSuggestion(end, end, "no tail",
      publicrule.Suggestion{Title: "Append a tail", Edits: []publicrule.TextEdit{{Pos: end, End: end, Text: "// tail\n"}}},
      publicrule.Suggestion{Title: "Append two tails", Edits: []publicrule.TextEdit{{Pos: end, End: end, Text: "// one\n"}, {Pos: end, End: end, Text: "// two\n"}}},
    )
    if saves {
      writeFile(t, main, "// saved\n"+source)
    }
  })

  cursor := func(line, character int) ([]lspCodeAction, string) {
    place := fmt.Sprintf(`{"line":%d,"character":%d}`, line, character)
    actions := runLSPCodeActionsForRangeForTest(t, root, uri, `{"start":`+place+`,"end":`+place+`}`, `{"only":["quickfix"]}`)
    var titles []string
    for _, action := range actions {
      titles = append(titles, action.Title)
    }
    return actions, strings.Join(titles, ", ")
  }
  offered, titles := cursor(1, 0)
  if want := "Append a tail, Append two tails"; titles != want {
    t.Fatalf("a cursor at the end is offered %q, want %q", titles, want)
  }
  if _, titles := cursor(0, len(source)-1); titles != "" {
    t.Errorf("a cursor before the end is offered %q", titles)
  }
  if _, titles := cursor(0, 7); titles != "Declare a variable" {
    t.Errorf("a cursor at the other finding is offered %q", titles)
  }

  choose := func(action lspCodeAction, change func(*lspSuggestionSelection)) *lspWorkspaceEdit {
    t.Helper()
    var selection lspSuggestionSelection
    if err := json.Unmarshal(action.Command.Arguments[1], &selection); err != nil {
      t.Fatal(err)
    }
    change(&selection)
    changed, err := json.Marshal(selection)
    if err != nil {
      t.Fatal(err)
    }
    return executeLSPCommandEditWithArgumentsForTest(t, root, action.Command.Command, []json.RawMessage{action.Command.Arguments[0], changed}, lintManifest(t))
  }
  as := func(*lspSuggestionSelection) {}
  edit := choose(offered[0], as)
  if edit == nil {
    t.Fatal("the chosen suggestion returned no edit")
  }
  if got := applyLSPWorkspaceEditForTest(t, source, edit.Changes[uri]); got != source+"// tail\n" {
    t.Errorf("the chosen suggestion gives %q", got)
  }
  for part, change := range map[string]func(*lspSuggestionSelection){
    "rule":        func(s *lspSuggestionSelection) { s.Rule = "lsp-suggestion/other" },
    "message":     func(s *lspSuggestionSelection) { s.Message = "another finding" },
    "place":       func(s *lspSuggestionSelection) { s.Pos = 0 },
    "index":       func(s *lspSuggestionSelection) { s.SuggestionIndex = 2 },
    "other index": func(s *lspSuggestionSelection) { s.SuggestionIndex = 1 },
    "title":       func(s *lspSuggestionSelection) { s.Title = "Append two tails" },
    "source":      func(s *lspSuggestionSelection) { s.SourceHash = lspSourceHash("another document") },
    "edits":       func(s *lspSuggestionSelection) { s.Fingerprint = lspSourceHash("another edit") },
  } {
    if edit := choose(offered[0], change); edit != nil {
      t.Errorf("a choice with another %s returned %+v", part, edit)
    }
  }
  if edit := choose(offered[1], as); edit != nil {
    t.Errorf("edits that exclude each other returned %+v", edit)
  }
  saves = true
  if edit := choose(offered[0], as); edit != nil {
    t.Errorf("a document saved meanwhile returned %+v", edit)
  }
}
