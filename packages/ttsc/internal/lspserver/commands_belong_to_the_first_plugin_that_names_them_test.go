package lspserver

import (
  "errors"
  "maps"
  "slices"
  "strings"
  "testing"
)

// TestCommandsBelongToTheFirstPluginThatNamesThem verifies the registry that a
// language server builds from its plugins.
//
// The editor learns each command once and sends it back without the name of a
// plugin, so exactly one plugin may own it. The plugins are asked in the order
// of the project's config, and a broken one must cost its own commands alone.
//
//  1. Ask six plugins, among them one with a cut answer and one that fails, for
//     their commands and their kinds of code actions.
//  2. Require the order of the questions, the owners, the kinds and the messages.
//
// @evidence contracts/testing.md#behavioral-verification discoverNativeCommandRegistry asks supplied plugins, and its questions, its three results and its log are compared.
// @evidence contracts/testing.md#independent-expectations The answers of the plugins are literals, and the first plugin that names a command is seen in them.
// @evidence contracts/testing.md#distinguishing-cases A command repeats inside one answer and in another plugin. An empty name is no command. Commands can fail or be malformed, and so can kinds after good commands, which then stay.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit whose plugins are a function. No sidecar starts.
func TestCommandsBelongToTheFirstPluginThatNamesThem(t *testing.T) {
  const commands, kinds = "lsp-command-ids", "lsp-code-action-kinds"
  answers := map[string]string{
    "first/" + commands:  `["","ttsc.fake.fix","ttsc.fake.fix"]`,
    "first/" + kinds:     `["","source.fixAll.ttsc","source.fixAll.ttsc"]`,
    "cut/" + commands:    `{`,
    "second/" + commands: `["ttsc.fake.fix","ttsc.fake.other"]`,
    "second/" + kinds:    `["source.fixAll.ttsc","refactor.rewrite"]`,
    "silent/" + commands: `["ttsc.fake.silent"]`,
    "vague/" + commands:  `["ttsc.fake.vague"]`,
    "vague/" + kinds:     `{`,
  }
  var plugins []NativeLSPPluginEntry
  for _, name := range []string{"first", "cut", "failed", "second", "silent", "vague"} {
    plugins = append(plugins, NativeLSPPluginEntry{Name: name, Binary: name + "-sidecar"})
  }
  var ids, actions, asked, messages []string
  owners := map[string]NativeLSPPluginEntry{}
  discoverNativeCommandRegistry(plugins, func(plugin NativeLSPPluginEntry, command string) ([]byte, error) {
    question := plugin.Name + "/" + command
    asked = append(asked, question)
    if answer, ok := answers[question]; ok {
      return []byte(answer), nil
    }
    return nil, errors.New("no answer to " + question)
  }, func(message string) { messages = append(messages, message) }, &ids, &actions, owners)

  if want := []string{
    "first/" + commands, "first/" + kinds,
    "cut/" + commands,
    "failed/" + commands,
    "second/" + commands, "second/" + kinds,
    "silent/" + commands, "silent/" + kinds,
    "vague/" + commands, "vague/" + kinds,
  }; !slices.Equal(asked, want) {
    t.Errorf("asked %v, want %v", asked, want)
  }
  if want := []string{"ttsc.fake.fix", "ttsc.fake.other", "ttsc.fake.silent", "ttsc.fake.vague"}; !slices.Equal(ids, want) {
    t.Errorf("the commands are %v, want %v", ids, want)
  }
  owning := map[string]string{}
  for command, plugin := range owners {
    owning[command] = plugin.Binary
  }
  if want := map[string]string{
    "ttsc.fake.fix":    "first-sidecar",
    "ttsc.fake.other":  "second-sidecar",
    "ttsc.fake.silent": "silent-sidecar",
    "ttsc.fake.vague":  "vague-sidecar",
  }; !maps.Equal(owning, want) {
    t.Errorf("the owners are %v, want %v", owning, want)
  }
  if want := []string{"source.fixAll.ttsc", "refactor.rewrite"}; !slices.Equal(actions, want) {
    t.Errorf("the kinds are %v, want %v", actions, want)
  }
  want := []string{
    `ttscserver: duplicate LSP command id "ttsc.fake.fix" from first ignored`,
    "ttscserver: cut lsp-command-ids returned invalid JSON: ",
    "no answer to failed/lsp-command-ids",
    `ttscserver: duplicate LSP command id "ttsc.fake.fix" from second ignored`,
    "no answer to silent/lsp-code-action-kinds",
    "ttscserver: vague lsp-code-action-kinds returned invalid JSON: ",
  }
  if !slices.EqualFunc(messages, want, strings.HasPrefix) {
    t.Errorf("the messages are %q, want them to begin with %q", messages, want)
  }
}
