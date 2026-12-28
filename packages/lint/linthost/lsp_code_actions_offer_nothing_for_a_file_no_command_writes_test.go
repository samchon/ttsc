package linthost

import (
  "path/filepath"
  "testing"
)

// TestLSPCodeActionsOfferNothingForAFileNoCommandWrites verifies that an editor
// sees no fix-all for a source of the Program that the command would refuse.
//
// The command returns null for a file under node_modules, where a write would
// follow a link into the dependency, and rejects a file outside of `--cwd`. A
// button for either would do nothing or fail.
//
//  1. Seed a project whose tsconfig lists such a file beside one of its own, both
//     with the same fixable violation.
//  2. Request `source.fixAll.ttsc` for the own file and require the command.
//  3. Request it for the other file and require an empty list.
//
// @evidence contracts/testing.md#behavioral-verification lsp-code-actions returns no action for an included, fixable source that the command does not write.
// @evidence contracts/testing.md#independent-expectations The URIs are authored, and the empty list follows from the boundary of the project, without a comparison with the command.
// @evidence contracts/testing.md#distinguishing-cases Each project offers fix-all for a file of its own with the same violation, so only the place of the other file explains the empty answer.
// @evidence contracts/testing.md#execution-ownership Calls run lsp-code-actions in process over temporary projects; no editor or built host is started.
func TestLSPCodeActionsOfferNothingForAFileNoCommandWrites(t *testing.T) {
  const source = "var value = 1;\nJSON.stringify(value);\nexport {};\n"
  for _, row := range []struct{ name, listed string }{
    {"a dependency", "node_modules/demo/index.ts"},
    {"a file outside of cwd", "../outside.ts"},
  } {
    t.Run(row.name, func(t *testing.T) {
      root := filepath.Join(t.TempDir(), "project")
      writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {
    "skipDefaultLibCheck": true,
    "target": "ES2022",
    "module": "commonjs",
    "strict": true
  },
  "files": ["`+row.listed+`", "main.ts"]
}
`)
      seedLintRules(t, root, map[string]string{"no-var": "error"})
      foreign, own := filepath.Join(root, filepath.FromSlash(row.listed)), filepath.Join(root, "main.ts")
      offered := func(path string) []lspCodeAction {
        return runLSPCodeActionsForTest(t, root, lintTestFileURI(t, path), `{"only":["source.fixAll.ttsc"]}`)
      }
      for _, path := range []string{foreign, own} {
        writeFile(t, path, source)
      }
      if got := actionCommandsForTest(offered(own)); len(got) != 1 || got[0] != commandLintFixAll {
        t.Errorf("the project's own file advertised %v, want fix-all", got)
      }
      if got := offered(foreign); len(got) != 0 {
        t.Errorf("%s advertised code actions: %#v", row.listed, got)
      }
    })
  }
}
