package linthost

import (
  "path/filepath"
  "testing"
)

// TestLSPFormatPathsUseEditorLanguageOverrides guards the resolver context
// used by editor-originated format requests.
//
// The project-wide, combined, and exact TypeScript values all disagree. LSP
// requests must resolve the real document language and select the exact scope.
// Every value is deliberately non-default so no path can pass by skipping
// settings. TestFormatPolicySelectsRulesAndFiles owns the project-wide command,
// which uses only the top-level value.
//
//  1. Seed conflicting top-level, combined-language and exact TypeScript settings.
//  2. Require four-space LSP output.
//
// @evidence contracts/testing.md#behavioral-verification Editor code actions offer the format command; disk/buffer formatting returns four-space TypeScript indentation. The action itself carries no formatted text.
// @evidence contracts/testing.md#independent-expectations The authored four-space text requires its exact indentation and semicolon.
// @evidence contracts/testing.md#distinguishing-cases Conflicting top-level 3, combined-language 6 and exact-language 4 values reject defaults and scope merging in the wrong order.
// @evidence contracts/testing.md#execution-ownership The native Go editor-settings resolver and formatter execute in process against JSON fixtures.
func TestLSPFormatPathsUseEditorLanguageOverrides(t *testing.T) {
  source := "function outer() {\n     const value = 1\n}\n"
  root := seedLintProject(t, source)
  writeFile(t, filepath.Join(root, ".vscode", "settings.json"), `{
  "editor.tabSize": 3,
  "[javascript][typescript]": { "editor.tabSize": 6 },
  "[typescript]": { "editor.tabSize": 4 }
}`)

  assertLSPFormatPaths(t, root, source, "function outer() {\n    const value = 1;\n}\n")
}
