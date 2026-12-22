package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCommandFormatLeavesUnparsableFilesUntouched verifies a file with a syntax
// error keeps its bytes, because its tree is the parser's guess and an edit
// computed from it can destroy what the user wrote.
//
//  1. Seed a file with an unclosed list, a file with merge conflict markers and
//     a valid file, all with text the formatter would change.
//  2. Run the public format command once.
//  3. Require exit code 2, a report that names both broken files, and an edit
//     in the valid file only.
//
// @evidence contracts/testing.md#behavioral-verification The public command decides the exit code, the report and every byte on disk.
// @evidence contracts/testing.md#independent-expectations The broken sources are compared with the text authored here, and the valid one with Prettier's layout.
// @evidence contracts/testing.md#distinguishing-cases The valid file proves the run still formats, so a command that gives up on the project fails.
// @evidence contracts/testing.md#execution-ownership One temporary project belongs to this test, which removes it.
func TestCommandFormatLeavesUnparsableFilesUntouched(t *testing.T) {
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "target": "ES2022", "module": "commonjs", "noEmit": true },
  "include": ["src"]
}
`)
  seedLintConfig(t, root, map[string]any{"format": map[string]any{}})
  broken := map[string]string{
    "unclosed.ts": "const a = 'x'\nfunction f( {\n  return [1,2\n}\n",
    "conflict.ts": "<<<<<<< HEAD\nconst a = 'x'\n=======\nconst a = 'y'\n>>>>>>> other\n",
  }
  for name, text := range broken {
    writeFile(t, filepath.Join(root, "src", name), text)
  }
  valid := filepath.Join(root, "src", "valid.ts")
  writeFile(t, valid, "const a = 'x'\n")

  code, stdout, stderr := runCommand(t, []string{
    "format", "--cwd", root, "--plugins-json", lintManifest(t),
  })
  if code != 2 {
    t.Errorf("want exit code 2 for unformatted files, got %d stdout=%q stderr=%q", code, stdout, stderr)
  }
  for name, text := range broken {
    assertFileText(t, filepath.Join(root, "src", name), text)
    if !strings.Contains(stderr, name) {
      t.Errorf("the report does not name %s: %q", name, stderr)
    }
  }
  assertFileText(t, valid, "const a = \"x\";\n")
}
