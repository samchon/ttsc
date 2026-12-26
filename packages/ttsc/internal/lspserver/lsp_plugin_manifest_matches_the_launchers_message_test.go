package lspserver

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/wirefixture"
)

// TestLSPPluginManifestMatchesTheLaunchersMessage verifies the host reads every
// member of the plugin manifest the launcher writes.
//
// The host ignores a member it does not know, so one renamed here would start a
// session without the project's plugins, or never end one whose selection
// changed. The TypeScript unit
// `test_ttscserver_launch_follows_every_answer_of_its_programs` checks the
// launch. `test_ttscserver_selection_keeps_sdk_fallbacks` checks the digest
// of the same three bytes ("one") recorded here for unit.go (#3382).
//
//  1. Read the recorded manifest with every member of each kind of entry.
//  2. Require every member set, none unknown, and the same message written back.
//
// @evidence contracts/testing.md#behavioral-verification The production manifest types decode and encode the message.
// @evidence contracts/testing.md#independent-expectations The message is a recorded literal of what the launcher writes.
// @evidence contracts/testing.md#distinguishing-cases A renamed, an added and a lost member differ in one of the three passes.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one recorded file.
func TestLSPPluginManifestMatchesTheLaunchersMessage(t *testing.T) {
  file := filepath.Join("..", "..", "test", "fixtures", "unit", "host-messages.json")
  if err := wirefixture.Compare(file, "languageServer", &NativePluginManifest{}); err != nil {
    t.Fatal(err)
  }
}
