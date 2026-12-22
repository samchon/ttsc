package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeSkipsSourcesDroppedByEarlierUpdates verifies that one request
// survives an earlier update removing a later changed source from the Program.
//
//  1. Load a project whose only path to `b.ts` is an import inside `a.ts`.
//  2. Drop that import and edit `b.ts` within one request naming `a.ts` first.
//  3. Require a completed check without `b.ts` diagnostics and a reported reload.
//
// @evidence contracts/testing.md#behavioral-verification Exercises the resident check state on disk edits and one request naming two changed sources. Asserts the returned status, diagnostics and Program telemetry instead of the update loop's internals.
// @evidence contracts/testing.md#independent-expectations The tsconfig lists only main.ts, so b.ts enters the Program through a.ts alone. Its var declaration raises one no-var diagnostic. After a.ts stops importing it, TypeScript no longer selects b.ts, so no diagnostic remains. The import edit changes the module graph, which TypeScript-Go rebuilds instead of updating in place.
// @evidence contracts/testing.md#distinguishing-cases The request names the import edit before the dropped source. Processing b.ts after its import is gone is the order that reached the Program update with a source the new Program no longer contains.
// @evidence contracts/testing.md#execution-ownership Drives the Go resident request operations in process with a temporary compiler project. The real Program supplies source selection and update telemetry.
func TestCheckServeSkipsSourcesDroppedByEarlierUpdates(t *testing.T) {
  runBesideOthers(t)
  root := seedLintProject(t, "import \"./a\";\nconst main = 1;\n")
  a := filepath.Join(root, "src", "a.ts")
  b := filepath.Join(root, "src", "b.ts")
  writeFile(t, a, "import \"./b\";\nexport const a = 1;\n")
  writeFile(t, b, "export var b = 1;\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  opts, err := parseSubcommandFlagsWithIO(
    "check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil,
  )
  if err != nil {
    t.Fatal(err)
  }
  state := &residentCheckState{}
  defer state.close()
  initial := state.run(opts, false)
  if initial.Status != 2 || strings.Count(initial.Stderr, "[no-var]") != 1 || initial.Telemetry.ProgramLoads != 1 {
    t.Fatalf("initial check: status=%d telemetry=%+v stderr=%q", initial.Status, initial.Telemetry, initial.Stderr)
  }

  writeFile(t, a, "export const a = 1;\n")
  writeFile(t, b, "export var b = 2;\n")
  reply := state.run(opts, state.apply(serveCheckRequest{Changed: []string{a, b}}))
  if reply.Status != 0 || reply.Stderr != "" || reply.Telemetry.Reused ||
    reply.Telemetry.ProgramLoads != 2 || reply.Telemetry.ProgramUpdates != 0 {
    t.Fatalf("check after dropping b.ts: status=%d telemetry=%+v stderr=%q", reply.Status, reply.Telemetry, reply.Stderr)
  }
}
