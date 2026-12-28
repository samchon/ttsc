package linthost

import (
  "path/filepath"
  "testing"
)

// TestCommandTransformOutputsAnEmptyJavaScriptFile verifies that transform
// answers for a source whose JavaScript is empty.
//
// A module with types alone leaves no statement, and under `module: preserve`
// the compiler adds neither a directive nor an empty export, so the text it
// writes is empty. Transform took that text for a missing output and failed the
// build of a valid file (samchon/ttsc#2932).
//
//  1. Create a clean project that preserves modules, with one type-only module.
//  2. Transform it to stdout, then to a file that holds an earlier output and
//     is named relative to `--cwd`, and to an absolute path in a new folder.
//  3. Assert that each succeeds, that nothing is printed, and that both files
//     are empty.
//
// @evidence contracts/testing.md#behavioral-verification The transform command answers for a type-only source with zero status and no stderr, once on stdout and once in the named file.
// @evidence contracts/testing.md#independent-expectations TypeScript erases an exported type alias, and module preserve keeps the module syntax that is left, which is none, so the expected text is the empty one.
// @evidence contracts/testing.md#distinguishing-cases The empty text on stdout and the overwritten earlier output differ from the failure status and message of a file that is not emitted. The process stands in another folder than `--cwd`, so a relative output beside the process would leave the earlier text. Sources with statements belong to the case of requested files.
// @evidence contracts/testing.md#execution-ownership Real command dispatch, diagnostics and compiler emit execute in the shared Go process on an owned temporary project, without an installed CLI or external compiler process.
func TestCommandTransformOutputsAnEmptyJavaScriptFile(t *testing.T) {
  root := t.TempDir()
  source := filepath.Join(root, "src", "main.ts")
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": {"checkers": 1, "skipDefaultLibCheck": true, "target": "ES2022", "module": "preserve", "strict": true, "rootDir": "src", "outDir": "dist"},
  "files": ["src/main.ts"]
}
`)
  writeFile(t, source, "export type Name = string;\n")
  seedLintRules(t, root, map[string]string{"no-var": "off"})
  transform := []string{
    "transform",
    "--cwd", root,
    "--file", source,
    "--plugins-json", lintManifest(t),
  }

  if code, stdout, stderr := runCommand(t, transform); code != 0 || stdout != "" || stderr != "" {
    t.Fatalf("an empty output did not answer: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }

  out := filepath.Join(root, "out.js")
  writeFile(t, out, "earlier output;\n")
  if code, stdout, stderr := runCommand(t, append(transform, "--out", "out.js")); code != 0 || stdout != "" || stderr != "" {
    t.Fatalf("an empty output was not written: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  assertFileText(t, out, "")

  nested := filepath.Join(root, "nested", "out.js")
  if code, stdout, stderr := runCommand(t, append(transform, "--out", nested)); code != 0 || stdout != "" || stderr != "" {
    t.Fatalf("an absolute output was not written: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  assertFileText(t, nested, "")
}
