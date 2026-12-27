package linthost

import (
  "path/filepath"
  "testing"
)

// TestCheckServeDropsAbandonedPrograms verifies that a rejected lint config
// cannot keep an invalidated generation alive (#3219).
//
//  1. Load a project and request its standalone checker.
//  2. Reject a config edit first with the Program compatible, then invalidated.
//  3. Repair the config and require a fresh load with a complete report.
//
// @evidence contracts/testing.md#behavioral-verification The resident check handles a real config failure before it can construct a replacement Program.
// @evidence contracts/testing.md#independent-expectations A compatible Program can answer after repair. An invalidated one cannot, so its standalone checker must leave on retirement and its loan must end on failure.
// @evidence contracts/testing.md#distinguishing-cases Closing on every config failure loses the compatible Program. Closing only after a load keeps the abandoned generation.
// @evidence contracts/testing.md#execution-ownership The temporary project runs in process with no mapper or daemon. The unit observes checker ownership and the retired generation directly.
func TestCheckServeDropsAbandonedPrograms(t *testing.T) {
  root := seedLintProject(t, "export const value = 1;\n")
  rules := map[string]string{"no-var": "error"}
  seedLintRules(t, root, rules)
  opts, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := &residentCheckState{}
  defer state.close()
  if first := state.cycle(opts, serveCheckRequest{}); first.Status != 0 {
    t.Fatalf("initial load: %s", first.Stderr)
  }
  old := state.program
  if old.ruleChecker() == nil {
    t.Fatal("missing standalone checker")
  }
  writeFile(t, filepath.Join(root, "lint.config.json"), "{ broken")
  if reply := state.cycle(opts, serveCheckRequest{}); reply.Status != 2 || reply.TypeScriptDiagnosticsReported || state.program != old || old.checker == nil {
    t.Fatal("a config error discarded a compatible program")
  }
  state.apply(serveCheckRequest{Invalidate: true})
  if old.checker != nil || state.program != nil || state.retired == nil {
    t.Error("retirement must release the checker and lend the parsed files")
  }
  if reply := state.run(opts, false); reply.Status != 2 || reply.TypeScriptDiagnosticsReported || state.retired != nil || state.program != nil {
    t.Error("retired program survived invalid configuration")
  }
  seedLintRules(t, root, rules)
  if reply := state.cycle(opts, serveCheckRequest{}); reply.Status != 0 || !reply.TypeScriptDiagnosticsReported || state.program == old || state.programLoads != 2 {
    t.Fatalf("repair did not load a new program: %#v", reply)
  }
}
