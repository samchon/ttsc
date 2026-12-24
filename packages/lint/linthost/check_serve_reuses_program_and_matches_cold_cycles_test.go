package linthost

import (
  "bytes"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeReusesProgramAndMatchesColdCycles verifies check-serve keeps one
// Program only across changes that preserve compiler topology.
//
// Residency is sound only if an incremental answer equals the established
// one-shot command, request-owned rule/reporting state is rebuilt, external
// data does not evict the Program, and a new TypeScript root does. The load and
// update counters are product telemetry, not a test-only hook.
//
//  1. Run a failing no-var cycle twice and require one Program load.
//  2. Fix and reintroduce the finding, comparing both replies with cold checks.
//  3. Apply an external JSON change without loading or updating the Program.
//  4. Change the import graph and then add a root, requiring a load each time.
//
// @evidence contracts/testing.md#behavioral-verification check-serve cycles distinguish no-var diagnostics, zero-error edits, reintroduced errors, external JSON changes, topology edits and added roots while checking Program load/update telemetry.
// @evidence contracts/testing.md#independent-expectations Authored source requires status 2 with a no-var diagnostic and status 0 after correction. An unchanged or external-only request retains the prior diagnostic while Program counts stay at literal expectations. Cold RunCheckWithIO supplies an independent execution path for the edited diagnostics.
// @evidence contracts/testing.md#distinguishing-cases An unchanged request avoids both loading and updating. Two same-topology edits update once each. A declared external JSON change preserves those counts. An added import and an added root each force a load. Removal and config changes belong to separate resident tests.
// @evidence contracts/testing.md#execution-ownership Drives residentCheckState (run and apply) and RunCheckWithIO in the shared Go test process against one temporary project that the test rewrites on disk between cycles; no daemon process, stdin framing or built binary is started.
func TestCheckServeReusesProgramAndMatchesColdCycles(t *testing.T) {
  runBesideOthers(t)
  root := seedLintProject(t, "var legacy = 1;\nJSON.stringify(legacy);\n")
  dependency := filepath.Join(root, "src", "dependency.ts")
  writeFile(t, dependency, "export const dependency = true;\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  base, err := parseSubcommandFlagsWithIO(
    "check-serve",
    []string{
      "--cwd", root,
      "--plugins-json", lintManifest(t),
    },
    nil,
    nil,
  )
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  state := &residentCheckState{}
  defer state.close()

  first := state.run(base, false)
  if first.Status != 2 ||
    first.Telemetry.ProgramLoads != 1 ||
    first.Telemetry.ProgramUpdates != 0 ||
    first.Telemetry.Reused ||
    !strings.Contains(first.Stderr, "[no-var]") {
    t.Fatalf("initial resident cycle = %#v", first)
  }

  unchanged := state.run(base, state.apply(serveCheckRequest{}))
  if unchanged.Status != first.Status ||
    unchanged.Stdout != first.Stdout ||
    unchanged.Stderr != first.Stderr ||
    unchanged.Telemetry.ProgramLoads != 1 ||
    unchanged.Telemetry.ProgramUpdates != 0 ||
    !unchanged.Telemetry.Reused {
    t.Fatalf("unchanged resident cycle = %#v", unchanged)
  }

  source := filepath.Join(root, "src", "main.ts")
  writeFile(t, source, "const modern = 1;\nJSON.stringify(modern);\n")
  incremental := state.run(
    base,
    state.apply(serveCheckRequest{Changed: []string{source}}),
  )
  var coldOut bytes.Buffer
  var coldErr bytes.Buffer
  coldCode := RunCheckWithIO(
    []string{
      "--cwd", root,
      "--plugins-json", lintManifest(t),
    },
    &coldOut,
    &coldErr,
  )
  if incremental.Status != 0 ||
    incremental.Status != coldCode ||
    incremental.Stdout != coldOut.String() ||
    incremental.Stderr != coldErr.String() {
    t.Fatalf(
      "incremental/cold mismatch\nresident=%#v\ncold=(%d,%q,%q)",
      incremental,
      coldCode,
      coldOut.String(),
      coldErr.String(),
    )
  }
  if incremental.Telemetry.ProgramLoads != 1 ||
    incremental.Telemetry.ProgramUpdates != 1 ||
    !incremental.Telemetry.Reused {
    t.Fatalf("incremental telemetry = %#v", incremental.Telemetry)
  }

  writeFile(t, source, "var legacy = 1;\nJSON.stringify(legacy);\n")
  failing := state.run(
    base,
    state.apply(serveCheckRequest{Changed: []string{source}}),
  )
  coldOut.Reset()
  coldErr.Reset()
  coldCode = RunCheckWithIO(
    []string{
      "--cwd", root,
      "--plugins-json", lintManifest(t),
    },
    &coldOut,
    &coldErr,
  )
  if failing.Status != coldCode ||
    failing.Stdout != coldOut.String() ||
    failing.Stderr != coldErr.String() {
    t.Fatalf(
      "failing incremental/cold mismatch\nresident=%#v\ncold=(%d,%q,%q)",
      failing,
      coldCode,
      coldOut.String(),
      coldErr.String(),
    )
  }
  if failing.Telemetry.ProgramLoads != 1 ||
    failing.Telemetry.ProgramUpdates != 2 ||
    !failing.Telemetry.Reused {
    t.Fatalf("failing incremental telemetry = %#v", failing.Telemetry)
  }

  external := filepath.Join(root, "openapi.json")
  writeFile(t, external, `{"openapi":"3.1.0"}`)
  externalCycle := state.run(
    base,
    state.apply(serveCheckRequest{
      Changed:  []string{external},
      External: []string{external},
    }),
  )
  if externalCycle.Status != failing.Status ||
    externalCycle.Stdout != failing.Stdout ||
    externalCycle.Stderr != failing.Stderr ||
    externalCycle.Telemetry.ProgramLoads != 1 ||
    externalCycle.Telemetry.ProgramUpdates != 2 ||
    !externalCycle.Telemetry.Reused {
    t.Fatalf("external-only resident cycle = %#v", externalCycle)
  }

  writeFile(
    t,
    source,
    "import { dependency } from \"./dependency\";\n"+
      "var legacy = dependency;\nJSON.stringify(legacy);\n",
  )
  importGraphCycle := state.run(
    base,
    state.apply(serveCheckRequest{Changed: []string{source}}),
  )
  if importGraphCycle.Telemetry.ProgramLoads != 2 ||
    importGraphCycle.Telemetry.ProgramUpdates != 2 ||
    importGraphCycle.Telemetry.Reused {
    t.Fatalf(
      "import-graph rebuild telemetry = %#v",
      importGraphCycle.Telemetry,
    )
  }

  added := filepath.Join(root, "src", "added.ts")
  writeFile(t, added, "export const added = true;\n")
  reloaded := state.run(
    base,
    state.apply(serveCheckRequest{Changed: []string{added}}),
  )
  if reloaded.Telemetry.ProgramLoads != 3 ||
    reloaded.Telemetry.Reused {
    t.Fatalf("topology reload telemetry = %#v", reloaded.Telemetry)
  }
}
