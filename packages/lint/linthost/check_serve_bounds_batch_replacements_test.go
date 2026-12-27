package linthost

import (
  "fmt"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeBoundsBatchReplacements verifies that a burst of body edits
// stops copying the lint Program for each member (samchon/ttsc#3076).
//
//  1. Load a clean entry that imports independent modules.
//  2. Combine 64 changes with equal saves and duplicates without reloading.
//  3. Change every module and require one reconstruction that keeps the entry
//     tree and reports the last module's new violation.
//  4. Repair that module and require incremental reuse with a clean report.
//
// @evidence contracts/testing.md#behavioral-verification Resident check operations report loads, updates and lint findings. The entry's source pointer records parse reuse.
// @evidence contracts/testing.md#independent-expectations The sole var declaration violates no-var. Replacing it with const clears the report.
// @evidence contracts/testing.md#distinguishing-cases Equal saves and repeated paths accompany the smaller burst. The larger one changes every member without moving an import.
// @evidence contracts/testing.md#execution-ownership The Go unit owns a temporary project and closes its in-process resident state.
func TestCheckServeBoundsBatchReplacements(t *testing.T) {
  runBesideOthers(t)
  const count = 128
  var entry strings.Builder
  for index := range count {
    fmt.Fprintf(&entry, "import \"./member%d\";\n", index)
  }
  root := seedLintProject(t, entry.String())
  main := filepath.Join(root, "src", "main.ts")
  paths := make([]string, count)
  for index := range paths {
    paths[index] = filepath.Join(root, "src", fmt.Sprintf("member%d.ts", index))
    writeFile(t, paths[index], "export const value = 0;\n")
  }
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  opts, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  opts.noEmit = true
  state := &residentCheckState{}
  defer state.close()
  if first := state.run(opts, false); first.Status != 0 || first.Telemetry.ProgramLoads != 1 {
    t.Fatalf("initial check: %+v %s", first.Telemetry, first.Stderr)
  }
  original := state.program.sourceFileByPath(main)
  check := func(changed []string) serveCheckResponse {
    return state.run(opts, state.apply(serveCheckRequest{Changed: changed}))
  }
  var mixed []string
  for index := range count / 2 {
    writeFile(t, paths[index], "export const value = 1;\n")
    mixed = append(mixed, paths[index+count/2], paths[index], paths[index])
  }
  if reply := check(mixed); reply.Status != 0 || !reply.Telemetry.Reused || reply.Telemetry.ProgramLoads != 1 || reply.Telemetry.ProgramUpdates != count {
    t.Fatalf("mixed check: %+v %s", reply.Telemetry, reply.Stderr)
  }
  for _, path := range paths[:count-1] {
    writeFile(t, path, "export const value = 2;\n")
  }
  writeFile(t, paths[count-1], "export var value = 2;\n")
  burst := check(paths)
  if loads := burst.Telemetry.ProgramLoads; loads != 2 {
    t.Fatalf("lint burst loads=%d, want 2", loads)
  }
  if burst.Telemetry.Reused || burst.Telemetry.ProgramUpdates != 2*count-1 || burst.Status != 2 || strings.Count(burst.Stderr, "[no-var]") != 1 {
    t.Fatalf("burst check: %+v %s", burst.Telemetry, burst.Stderr)
  }
  if original == nil || state.program.sourceFileByPath(main) != original {
    t.Fatal("the burst did not preserve the entry tree")
  }
  writeFile(t, paths[count-1], "export const value = 3;\n")
  if reply := check(paths[count-1:]); reply.Status != 0 || reply.Stderr != "" || !reply.Telemetry.Reused || reply.Telemetry.ProgramLoads != 2 {
    t.Fatalf("repair: %+v %s", reply.Telemetry, reply.Stderr)
  }
}
