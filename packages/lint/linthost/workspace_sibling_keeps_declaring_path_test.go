//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestWorkspaceSiblingKeepsDeclaringPath verifies that completed tsconfig
// traversals preserve the path relative bases were resolved from (#3466).
//
//  1. Link two siblings to one preset that extends a parent-relative policy.
//  2. Resolve both orders with a shared memo, check both policy reads
//     and require another lookup in the same context to reuse its work.
//  3. Make the preset extend itself through a different spelling and
//     require the active physical cycle to be rejected.
//
// @evidence contracts/testing.md#behavioral-verification The sibling plugin resolver reads actual tsconfig chains and supplies both selected configs and workspace observations.
// @evidence contracts/testing.md#independent-expectations Each authored parent policy names its own directory. Both parent files must have byte observations from the traversal.
// @evidence contracts/testing.md#distinguishing-cases The shared preset has identical bytes and target in both orders. An active alias still closes a cycle even though finished traversals differ.
// @evidence contracts/testing.md#execution-ownership Temporary directory links and JSON files exercise the in-process resolver without a compiler process or watcher.
func TestWorkspaceSiblingKeepsDeclaringPath(t *testing.T) {
  root := realProjectPath(t.TempDir())
  shared := filepath.Join(root, "shared")
  preset := filepath.Join(shared, "preset.json")
  writeFile(t, preset, `{"extends":"../policy.json"}`)
  for _, name := range []string{"a", "b"} {
    dir := filepath.Join(root, name)
    linkWorkspaceDirectory(t, filepath.Join(dir, "base"), shared)
    writeFile(t, filepath.Join(dir, "tsconfig.json"), `{"extends":"./base/preset.json"}`)
    writeFile(t, filepath.Join(dir, "policy.json"), `{"compilerOptions":{"plugins":[{"transform":"@ttsc/lint","configFile":"`+name+`.json"}]}}`)
  }
  for _, order := range [][]string{{"a", "b"}, {"b", "a"}} {
    consulted := newConsultedWorkspaceInputs(nil)
    completed := map[string]tsconfigPluginsResult{}
    for _, name := range order {
      config := filepath.Join(root, name, "tsconfig.json")
      entry, unread, err := resolveSiblingLintPlugin(config, consulted, completed)
      if err != nil || unread != nil || entry == nil || entry.Config["configFile"] != name+".json" {
        t.Fatalf("sibling preset selected another parent for %s in %v: entry=%+v unread=%v err=%v", name, order, entry, unread, err)
      }
    }
    inputs := consulted.snapshot()
    for _, name := range order {
      policy := filepath.Join(root, name, "policy.json")
      if !strings.HasPrefix(workspaceInputObservation(inputs, policy), "sha256:") {
        t.Errorf("missing parent policy read for %s: %v", policy, inputs)
      }
      repeated := newConsultedWorkspaceInputs(nil)
      entry, unread, err := resolveSiblingLintPlugin(filepath.Join(root, name, "tsconfig.json"), repeated, completed)
      if err != nil || unread != nil || entry == nil || entry.Config["configFile"] != name+".json" || len(repeated.snapshot()) != 0 {
        t.Errorf("completed traversal for %s was not reused: entry=%+v reads=%v err=%v", name, entry, repeated.snapshot(), err)
      }
    }
  }
  linkWorkspaceDirectory(t, filepath.Join(root, "a", "other"), shared)
  writeFile(t, preset, `{"extends":"../other/preset.json"}`)
  _, _, err := resolveSiblingLintPlugin(filepath.Join(root, "a", "tsconfig.json"), newConsultedWorkspaceInputs(nil), map[string]tsconfigPluginsResult{})
  if err == nil || !strings.Contains(err.Error(), "circular tsconfig extends detected") {
    t.Errorf("physical cycle through another link: %v", err)
  }
}
