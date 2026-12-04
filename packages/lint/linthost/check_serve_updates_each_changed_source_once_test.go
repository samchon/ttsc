package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeUpdatesEachChangedSourceOnce verifies program reuse for repeated
// notifications that name the same compiler source.
//
//  1. Load a project with two sources that each raise one lint diagnostic.
//  2. Fix both and send one request repeating both paths as file URIs.
//  3. Require both diagnostics to clear with two updates and no reload.
//
// @evidence contracts/testing.md#behavioral-verification Exercises the resident check state on disk edits and a request containing absolute paths and file URIs. Asserts the returned diagnostic result, load and update counts, and reuse status.
// @evidence contracts/testing.md#independent-expectations The two authored var declarations each violate no-var. Replacing each with const removes its diagnostic. Two changed source files require exactly two Program updates.
// @evidence contracts/testing.md#distinguishing-cases Adjacent different paths each require an update, while repeated path and URI notifications for either path share it. A subsequent empty request adds no update.
// @evidence contracts/testing.md#execution-ownership Drives the Go resident request operations in process with a temporary compiler project. The real Program supplies source identity and update telemetry.
func TestCheckServeUpdatesEachChangedSourceOnce(t *testing.T) {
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
  for _, request := range []serveCheckRequest{changed, {}} {
    reply := state.run(opts, state.apply(request))
    if reply.Status != 0 || reply.Stderr != "" || !reply.Telemetry.Reused ||
      reply.Telemetry.ProgramLoads != 1 || reply.Telemetry.ProgramUpdates != 2 {
      t.Fatalf("check after %v: status=%d telemetry=%+v stderr=%q", request.Changed, reply.Status, reply.Telemetry, reply.Stderr)
    }
  }
}
