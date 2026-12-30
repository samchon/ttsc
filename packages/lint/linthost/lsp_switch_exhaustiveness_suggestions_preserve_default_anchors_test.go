package linthost

import (
  "fmt"
  "path/filepath"
  "strings"
  "testing"
)

// TestLSPSwitchExhaustivenessSuggestionsPreserveDefaultAnchors verifies
// missing-case edits remain opt-in and are inserted before both kinds of
// recognized defaults.
//
// The place of a new case is found in the user's text. A case behind a default, or
// one on the line of a comment, would change what the switch says.
//
//  1. Ask for the suggestion of a switch with a default, with a comment in place of
//     one, without any clause, and without a default that its options require.
//  2. Execute it, and require the authored source.
//  3. Require that source.fixAll.ttsc offers nothing for it.
//  4. Check the new source with the real lint command, and require no finding.
//
// @evidence contracts/testing.md#behavioral-verification Command-backed switch suggestions preserve unique-symbol/default and enum/comment anchors, use safe quoted-member syntax, fill empty switches and re-check rewritten sources.
// @evidence contracts/testing.md#independent-expectations Each expected source is authored whole, with the place, the indentation and the body of the new clauses. Only the quotes of a quoted member may be either kind, because the compiler prints them. The clean check uses the same rule and the compiler, so it cannot certify exhaustiveness alone.
// @evidence contracts/testing.md#distinguishing-cases Four switch shapes are each suggested and executed: a unique-symbol union before a real default, a namespace-qualified enum before a trailing comment, an empty switch over an enum with a quoted member, and an open string switch with requireDefaultForNonUnion. None of them may appear in source.fixAll.ttsc.
// @evidence contracts/testing.md#execution-ownership Calls run lsp-code-actions, lsp-execute-command and check in process through the shared helpers for four temporary projects; no editor or built host is started.
func TestLSPSwitchExhaustivenessSuggestionsPreserveDefaultAnchors(t *testing.T) {
  const body = `: { throw new Error("Not implemented yet"); }`
  for _, row := range []struct {
    name           string
    requireDefault bool
    // before is the text above the switch, and line the one the switch is on.
    before    string
    line      int
    old, want string
  }{
    {
      name:   "a unique symbol before a default",
      before: "declare const first: unique symbol;\ndeclare const second: unique symbol;\ndeclare const value: typeof first | typeof second;\n",
      line:   3,
      old:    "switch (value) {\n  case first:\n    break;\n  default:\n    break;\n}\n",
      want:   "switch (value) {\n  case first:\n    break;\n  case second" + body + "\n  default:\n    break;\n}\n",
    },
    {
      name:   "an enum member before a comment",
      before: "namespace Domain {\n  export enum Mode { Ready, Done }\n}\ndeclare const value: Domain.Mode;\n",
      line:   4,
      old:    "switch (value) {\n  case Domain.Mode.Ready:\n    break // no default\n}\n",
      want:   "switch (value) {\n  case Domain.Mode.Ready:\n    break \n  case Domain.Mode.Done" + body + "\n  // no default\n}\n",
    },
    {
      name:   "every member of an empty switch",
      before: "enum Weird { \"test-test\" = \"test-test\", plain = \"plain\" }\ndeclare const value: Weird;\n",
      line:   2,
      old:    "switch (value) {}\n",
      want:   "switch (value) {\n  case Weird[\"test-test\"]" + body + "\n  case Weird.plain" + body + "\n}\n",
    },
    {
      name:           "a default behind the last case",
      requireDefault: true,
      before:         "declare const value: string;\n",
      line:           1,
      old:            "switch (value) {\n  case \"known\":\n    break;\n}\n",
      want:           "switch (value) {\n  case \"known\":\n    break;\n  default" + body + "\n}\n",
    },
  } {
    t.Run(row.name, func(t *testing.T) {
      source := row.before + row.old
      root := seedLintProject(t, source)
      seedLintConfig(t, root, map[string]any{
        "rules": map[string]any{
          switchExhaustivenessCheckRuleName: []any{"error", map[string]any{"requireDefaultForNonUnion": row.requireDefault}},
        },
      })
      uri := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
      action := switchExhaustivenessSuggestionActionForTest(t, root, uri, row.line)
      fixed := applySwitchExhaustivenessSuggestionForTest(t, root, uri, source, action)
      // The compiler prints the name of a quoted member, and either quote is right.
      if got := strings.ReplaceAll(fixed, "['test-test']", "[\"test-test\"]"); got != row.before+row.want {
        t.Errorf("the suggestion gives\n%s\nwant\n%s", got, row.before+row.want)
      }
      fixAll := runLSPCodeActionsForRangeForTest(
        t,
        root,
        uri,
        fmt.Sprintf(`{"start":{"line":%d,"character":0},"end":{"line":%d,"character":0}}`, row.line, row.line+1),
        `{"only":["source.fixAll.ttsc"]}`,
      )
      if len(fixAll) != 0 {
        t.Errorf("suggestion-only finding leaked into source.fixAll.ttsc: %#v", fixAll)
      }
      assertSwitchExhaustivenessSuggestedSourceForTest(t, root, fixed)
    })
  }
}

func switchExhaustivenessSuggestionActionForTest(
  t *testing.T,
  root string,
  uri string,
  line int,
) lspCodeAction {
  t.Helper()
  rangeJSON := fmt.Sprintf(
    `{"start":{"line":%d,"character":0},"end":{"line":%d,"character":0}}`,
    line,
    line+1,
  )
  actions := runLSPCodeActionsForRangeForTest(
    t,
    root,
    uri,
    rangeJSON,
    `{"only":["quickfix"]}`,
  )
  if len(actions) != 1 || actions[0].Kind != "quickfix.ttsc" ||
    actions[0].Command == nil || actions[0].Command.Command != commandLintApplySuggestion {
    t.Fatalf("switch suggestion actions = %#v", actions)
  }
  return actions[0]
}

func applySwitchExhaustivenessSuggestionForTest(
  t *testing.T,
  root string,
  uri string,
  source string,
  action lspCodeAction,
) string {
  t.Helper()
  edit := executeLSPCommandEditWithArgumentsForTest(
    t,
    root,
    action.Command.Command,
    action.Command.Arguments,
    lintManifest(t),
  )
  if edit == nil {
    t.Fatal("switch suggestion returned no workspace edit")
  }
  return applyLSPWorkspaceEditForTest(t, source, edit.Changes[uri])
}

func assertSwitchExhaustivenessSuggestedSourceForTest(t *testing.T, root string, source string) {
  t.Helper()
  writeFile(t, filepath.Join(root, "src", "main.ts"), source)
  code, stdout, stderr := runCommand(t, []string{
    "check",
    "--cwd", root,
    "--plugins-json", lintManifest(t),
  })
  if code != 0 || stdout != "" || stderr != "" {
    t.Fatalf("suggested source did not re-check cleanly: code=%d stdout=%q stderr=%q\n%s", code, stdout, stderr, source)
  }
}
