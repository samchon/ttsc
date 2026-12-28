package linthost

import (
  "path/filepath"
  "testing"
)

// TestLSPFormatPathsHonorEntryIgnores verifies that the action list, the disk
// command and the buffer command of the formatter leave an ignored file alone.
//
// The entry carries rules beside its ignores. An entry of ignores alone excludes
// files from the whole config, so it takes another branch of the resolver.
//
//  1. Configure a source ignored by an entry that also carries a lint rule.
//  2. Require empty action/edit responses from each format path.
//
// @evidence contracts/testing.md#behavioral-verification A rules-bearing entry ignoring src/main.ts yields no action, no disk edit and an empty buffer edit.
// @evidence contracts/testing.md#independent-expectations Empty action/edit expectations independently require a no-op from each front door.
// @evidence contracts/testing.md#distinguishing-cases An ignore entry containing no-var-off rules distinguishes retained ignores from a special ignore-only entry; sibling default hosts supply positive formatting controls.
// @evidence contracts/testing.md#execution-ownership All requests use the existing native Go unit process and a private ignored fixture; no native binary, evaluator or formatter subprocess is invoked.
func TestLSPFormatPathsHonorEntryIgnores(t *testing.T) {
  source := "const value = 1\n"
  root := seedLintProject(t, source)
  seedLintConfig(t, root, map[string]any{
    "ignores": []string{"src/main.ts"},
    "rules":   map[string]any{"no-var": "off"},
  })
  uri := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))

  if actions := runLSPCodeActionsForTest(t, root, uri, `{"only":["source.format"]}`); len(actions) != 0 {
    t.Errorf("ignored format actions = %#v, want none", actions)
  }
  if edit := executeLSPCommandEditForTest(t, root, uri, commandFormatDocument); edit != nil {
    t.Errorf("ignored disk format edit = %#v, want nil", edit)
  }
  if edit := executeLSPFormatBufferEditForTest(t, root, uri, source); len(edit.Changes) != 0 {
    t.Errorf("ignored buffer format edit = %#v, want no changes", edit)
  }
}
