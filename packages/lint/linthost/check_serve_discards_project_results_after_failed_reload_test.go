//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeDiscardsProjectResultsAfterFailedReload verifies that a
// rejected tsconfig cannot hide a change of compiler options on repair (#3278).
//
//  1. Retain a project finding that names the target of a paths alias.
//  2. Reject a malformed tsconfig and check that the result left with the
//     Program whose options explained that target.
//  3. Repair the alias without editing any source. Require the new target
//     both on recovery and when reusing the recovered result.
//
// @evidence contracts/testing.md#behavioral-verification The resident check loads the config from disk and prints the module the project rule resolved.
// @evidence contracts/testing.md#independent-expectations Both possible targets stay in the project. Only the authored paths mapping changes which one the rule must name.
// @evidence contracts/testing.md#distinguishing-cases A failed load separates the two mappings. TestResidentProjectRulesKeepTheirResults covers a direct change between valid configs.
// @evidence contracts/testing.md#execution-ownership The in-process host uses a temporary project and the registered reuse-probe/claimed rule.
func TestCheckServeDiscardsProjectResultsAfterFailedReload(t *testing.T) {
  root := realProjectPath(t.TempDir())
  config := filepath.Join(root, "tsconfig.json")
  alias := func(target string) {
    writeFile(t, config, `{"compilerOptions":{"checkers":1,"skipDefaultLibCheck":true,"lib":["ES2022"],"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","paths":{"@side":["./src/`+target+`"]}},"include":["src"]}`)
  }
  alias("left.ts")
  writeFile(t, filepath.Join(root, "src", "main.ts"), "export { side } from \"@side\";\n")
  writeFile(t, filepath.Join(root, "src", "left.ts"), "export const side = 1;\n")
  writeFile(t, filepath.Join(root, "src", "right.ts"), "export const side = 2;\n")
  seedLintRules(t, root, map[string]string{claimedSources.Name(): "error"})
  opts, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := &residentCheckState{}
  defer state.close()
  first := state.cycle(opts, serveCheckRequest{})
  if !strings.Contains(first.Stderr, "the alias of left.ts") || state.projectResults.byName[claimedSources.Name()] == nil ||
    state.engine == nil || len(state.engine.projectSelection.sources) == 0 {
    t.Fatalf("missing initial project result: %s", first.Stderr)
  }

  writeFile(t, config, "{ broken")
  failed := state.cycle(opts, serveCheckRequest{Invalidate: true, ProgramFilesHeld: true})
  if failed.Status != 2 || failed.TypeScriptDiagnosticsReported || failed.ProgramFilesUnchanged || len(failed.ProgramFiles) != 0 || state.program != nil {
    t.Fatalf("expected a rejected tsconfig without a loaded Program: %+v", failed)
  }
  if len(state.projectResults.byName) != 0 {
    t.Error("failed reload retained project results")
  }
  if state.engine != nil && (state.engine.projectSelection.files != nil || state.engine.projectSelection.sources != nil) {
    t.Error("failed reload retained the previous source selection")
  }

  alias("right.ts")
  for _, step := range []string{"repair", "repeat"} {
    reply := state.cycle(opts, serveCheckRequest{Complete: true})
    if !reply.TypeScriptDiagnosticsReported || !strings.Contains(reply.Stderr, "the alias of right.ts") || strings.Contains(reply.Stderr, "the alias of left.ts") {
      t.Errorf("%s: expected only the repaired alias: %s", step, reply.Stderr)
    }
  }
  if state.projectResults.checks != 2 || state.projectResults.reuses != 1 {
    t.Errorf("project checks = %d and reuses = %d, want 2 and 1", state.projectResults.checks, state.projectResults.reuses)
  }
}
