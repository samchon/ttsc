package linthost

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeUpdatesEachChangedSourceOnce verifies program reuse for repeated
// notifications that name the same compiler source.
//
//  1. Load a project with two sources that each raise one lint diagnostic.
//  2. Fix both and repeat the notifications as paths, URIs and a case alias when available.
//  3. Require both diagnostics to clear with two updates and no reload.
//  4. Where the alternate case names no file, require a reload for that path.
//
// @evidence contracts/testing.md#behavioral-verification Exercises the resident check state on disk edits and a request containing absolute paths, file URIs and, when the volume supports it, a case alias. Asserts the returned diagnostics, update count and reuse, including a reload for an absent case variant.
// @evidence contracts/testing.md#independent-expectations The two authored var declarations each violate no-var. Replacing each with const removes its diagnostic. Two changed source files require exactly two Program updates.
// @evidence contracts/testing.md#distinguishing-cases Different sources each require an update. Repeated path, URI and available case-alias notifications share one update per source. An empty request adds no update, and an absent alternate-case path remains an unknown source.
// @evidence contracts/testing.md#execution-ownership Drives the Go resident request operations in process with a temporary compiler project. The real Program supplies source identity and update telemetry.
func TestCheckServeUpdatesEachChangedSourceOnce(t *testing.T) {
  runBesideOthers(t)
  root := seedLintProject(t, "import \"./dependency\";\nvar main = 1;\n")
  source := filepath.Join(root, "src", "main.ts")
  dependency := filepath.Join(root, "src", "dependency.ts")
  writeFile(t, dependency, "export var dependency = 1;\n")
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
  if initial.Status != 2 || strings.Count(initial.Stderr, "[no-var]") != 2 || initial.Telemetry.ProgramLoads != 1 {
    t.Fatalf("initial check: status=%d telemetry=%+v stderr=%q", initial.Status, initial.Telemetry, initial.Stderr)
  }

  writeFile(t, source, "import \"./dependency\";\nconst main = 1;\n")
  writeFile(t, dependency, "export const dependency = 1;\n")
  changed := serveCheckRequest{Changed: []string{
    source, lintTestFileURI(t, dependency), lintTestFileURI(t, source), dependency, source,
  }}
  alternate := filepath.Join(root, "src", "MAIN.ts")
  _, aliasErr := os.Stat(alternate)
  if aliasErr == nil {
    changed.Changed = append([]string{lintTestFileURI(t, alternate)}, changed.Changed...)
  } else if !os.IsNotExist(aliasErr) {
    t.Fatal(aliasErr)
  }
  for _, request := range []serveCheckRequest{changed, {}} {
    reply := state.run(opts, state.apply(request))
    if reply.Status != 0 || reply.Stderr != "" || !reply.Telemetry.Reused ||
      reply.Telemetry.ProgramLoads != 1 || reply.Telemetry.ProgramUpdates != 2 {
      t.Fatalf("check after %v: status=%d telemetry=%+v stderr=%q", request.Changed, reply.Status, reply.Telemetry, reply.Stderr)
    }
  }
  if os.IsNotExist(aliasErr) {
    reply := state.run(opts, state.apply(serveCheckRequest{Changed: []string{alternate}}))
    if reply.Status != 0 || reply.Telemetry.Reused ||
      reply.Telemetry.ProgramLoads != 2 || reply.Telemetry.ProgramUpdates != 2 {
      t.Fatalf("absent alternate-case source: status=%d telemetry=%+v stderr=%q", reply.Status, reply.Telemetry, reply.Stderr)
    }
  }
}
