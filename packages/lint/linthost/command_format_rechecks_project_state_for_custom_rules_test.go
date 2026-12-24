package linthost

import (
  "bytes"
  "path/filepath"
  "testing"
)

// TestCommandFormatRechecksProjectStateForCustomRules verifies a custom
// formatter sees checker and project results after an imported type changes.
//
//  1. Format with a string import and require the contributor to leave FIRST.
//  2. Change only the import to a number and require FIRST to reach FINAL.
//  3. Reformat the settled file and count the project passes for each call.
//
// @evidence contracts/testing.md#behavioral-verification Runs the project cascade of the format command on the same project before and after an import edit. It requires the exact file and counts actual project-rule callbacks.
// @evidence contracts/testing.md#independent-expectations The fixture's number guard and staged FIRST, SECOND and FINAL edits imply one check for each call without an edit and three for the two writes and final check.
// @evidence contracts/testing.md#distinguishing-cases A string import blocks the custom rewrite. A number import requires both passes. A settled run checks once. TestCommandFormatSkipsUnusedProjectChecks owns the zero-check builtin-only case.
// @evidence contracts/testing.md#execution-ownership The cascade types and writes a project by contract, so two files stand in a folder the test removes. No command, build or process runs.
func TestCommandFormatRechecksProjectStateForCustomRules(t *testing.T) {
  const frontmatter = "import { imported } from \"./dep\";\nconst value = imported;\n"
  const initial = frontmatter + "const bufferOnly = \"FIRST\";\n"
  const final = frontmatter + "const bufferOnly = \"FINAL\";\n"
  root := t.TempDir()
  main := filepath.Join(root, "main.ts")
  dependency := filepath.Join(root, "dep.ts")
  writeFile(t, main, initial)
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true},"files":["main.ts"]}`)
  rules, err := collectConfigStore(map[string]any{
    "format": map[string]any{},
    "rules": map[string]any{
      dirtyBufferFormatContributorName: "error",
      dirtyBufferFormatProjectName:     "error",
    },
  }, root, "")
  if err != nil {
    t.Fatal(err)
  }
  format := func(want string, wantChecks uint64) {
    t.Helper()
    engine, err := newFormatEngine(rules, root)
    if err != nil {
      t.Fatal(err)
    }
    if engine.formatsAlone() {
      t.Fatal("a contributor's rule may read more than its file")
    }
    before := dirtyBufferFormatProjectCalls.Load()
    var stderr bytes.Buffer
    outcome, code := formatCascade(&subcommandOpts{cwd: root, tsconfig: "tsconfig.json", process: fixtureProcess}, engine, &stderr)
    if code != 0 || stderr.Len() != 0 || len(outcome.unsettled) != 0 || len(outcome.unparsed) != 0 {
      t.Fatalf("format cascade: code=%d stderr=%q outcome=%+v", code, stderr.String(), outcome)
    }
    assertFileText(t, main, want)
    if checks := dirtyBufferFormatProjectCalls.Load() - before; checks != wantChecks {
      t.Fatalf("project checks = %d, want %d", checks, wantChecks)
    }
  }

  writeFile(t, dependency, "export let imported = \"text\";\n")
  format(initial, 1)
  writeFile(t, dependency, "export let imported = 1;\n")
  format(final, 3)
  format(final, 1)
}
