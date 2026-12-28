package linthost

import (
  "path/filepath"
  "testing"
)

// TestLSPCodeActionsReturnsEmptyForOutsideCwdTarget verifies command
// advertising respects the project boundary.
//
// ExecuteCommand rejects targets outside `--cwd` before reading them. Code
// actions should make the same decision up front so VSCode does not show a
// fix-all command that will fail when selected.
//
// 1. Seed a project whose tsconfig includes a file outside cwd and one inside.
// 2. Enable a fixable lint rule that both files violate.
// 3. Request `source.fixAll.ttsc` for the inner file and require the command.
// 4. Request it for the outside file URI and assert the action list is empty.
//
// @evidence contracts/testing.md#behavioral-verification lsp-code-actions rejects an included, fixable source outside cwd by returning no actions, rather than offering a failing fix-all command.
// @evidence contracts/testing.md#independent-expectations The fixture supplies the outside URI and independent empty-array expectation from the workspace mutation boundary.
// @evidence contracts/testing.md#distinguishing-cases The tsconfig lists ../outside.ts and main.ts with the same authored no-var violation. main.ts is offered fix-all, so only the location outside --cwd explains the empty answer.
// @evidence contracts/testing.md#execution-ownership Calls run lsp-code-actions in process through runLSPCodeActionsForTest over a temporary project whose tsconfig lists a file outside the project directory; no editor or built host is started.
func TestLSPCodeActionsReturnsEmptyForOutsideCwdTarget(t *testing.T) {
  parent := t.TempDir()
  root := filepath.Join(parent, "project")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "skipDefaultLibCheck": true,
    "target": "ES2022",
    "module": "commonjs",
    "strict": true
  },
  "files": ["../outside.ts", "main.ts"]
}
`)
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  outside := filepath.Join(parent, "outside.ts")
  writeFile(t, outside, "var outside = 1;\nJSON.stringify(outside);\nexport {};\n")
  uri := lintTestFileURI(t, outside)

  own := filepath.Join(root, "main.ts")
  writeFile(t, own, "var own = 1;\nJSON.stringify(own);\nexport {};\n")

  const context = `{"only":["source.fixAll.ttsc"]}`
  offered := actionCommandsForTest(runLSPCodeActionsForTest(t, root, lintTestFileURI(t, own), context))
  if len(offered) != 1 || offered[0] != commandLintFixAll {
    t.Fatalf("the project's own file advertised %v, want fix-all", offered)
  }
  actions := runLSPCodeActionsForTest(t, root, uri, context)
  if len(actions) != 0 {
    t.Fatalf("outside-cwd target advertised code actions: %#v", actions)
  }
}
