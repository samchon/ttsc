package lspserver

import (
  "encoding/json"
  "slices"
  "testing"
)

// TestCodeActionsNeedACommandOfTheirPlugin verifies which code actions of a
// plugin reach the editor.
//
// The editor runs an action by its command, and the host sends that command back
// to the plugin that advertised it. An action with an edit of its own would
// change files without the plugin, and a command of nobody or of another plugin
// would run elsewhere. The ownership is asked last, since an action without a
// command names nothing to ask about.
//
//  1. Admit actions that differ in their edit, their command and its owner.
//  2. Require the literal refusal, and the commands whose owner was asked.
//
// @evidence contracts/testing.md#behavioral-verification nativeCodeActionRejection decides each action, and its message and its questions about owners are compared.
// @evidence contracts/testing.md#independent-expectations Each refusal is written out. LSP lets an absent and a null edit mean the same.
// @evidence contracts/testing.md#distinguishing-cases An absent, an empty and a null edit are no edit, and an object without changes is one. An owned command differs from a foreign one in its owner alone.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit with an owner table of its own. No sidecar and no editor takes part.
func TestCodeActionsNeedACommandOfTheirPlugin(t *testing.T) {
  own, foreign := &LSPCommand{Command: "ttsc.fake.fix"}, &LSPCommand{Command: "ttsc.fake.other"}
  const direct = `ttscserver: literal returned direct LSP edit for action "Fix"; command-backed actions are required`
  for _, row := range []struct {
    name    string
    edit    string
    command *LSPCommand
    want    string
    asked   []string
  }{
    {"no edit", "", own, "", []string{"ttsc.fake.fix"}},
    {"a null edit", " \nnull\t", own, "", []string{"ttsc.fake.fix"}},
    {"an empty edit", `{}`, own, direct, nil},
    {"an edit without a change", `{"changes":{}}`, own, direct, nil},
    {"an edit alone", `{}`, nil, direct, nil},
    {"nothing to run", "null", nil, `ttscserver: literal returned commandless LSP action "Fix"; command-backed actions are required`, nil},
    {"a command of another plugin", "", foreign, `ttscserver: literal returned unowned LSP command "ttsc.fake.other"`, []string{"ttsc.fake.other"}},
  } {
    var asked []string
    action := LSPCodeAction{Title: "Fix", Edit: json.RawMessage(row.edit), Command: row.command}
    got := nativeCodeActionRejection(NativeLSPPluginEntry{Name: "literal"}, action, func(command string) bool {
      asked = append(asked, command)
      return command == own.Command
    })
    if got != row.want || !slices.Equal(asked, row.asked) {
      t.Errorf("%s: %q after asking for %v, want %q after %v", row.name, got, asked, row.want, row.asked)
    }
  }
}
