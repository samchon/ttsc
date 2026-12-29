package linthost

import (
  "bytes"
  "path/filepath"
  "runtime"
  "testing"
  "weak"
)

// TestCheckServeReleasesPreviousProgramBeforeChecking verifies a resident check
// type-checks only what an edit affects and holds no reference to the previous
// compiler Program, whose checkers hold every checked type, while it does so
// (#2134, #2171).
//
// The stored wrapper and the type-aware dependency graph each kept the old
// Program reachable until the new report was complete, so two checked
// generations were live together.
//
//  1. Check a project whose type-aware rule builds the dependency graph.
//  2. Edit a body, move an import, then invalidate for a reload.
//  3. Before each check starts, collect garbage and require the previous
//     compiler Program to be gone.
//  4. Require the checked-file count of each cycle and a cold check's reply.
//
// @evidence contracts/testing.md#behavioral-verification Real check-serve cycles run the production lint and diagnostic path, observed at the point where the compiler query starts.
// @evidence contracts/testing.md#independent-expectations Reachability is the Go collector's own answer; each count is the number of files whose text or imported declarations the cycle changed.
// @evidence contracts/testing.md#distinguishing-cases An in-place edit, a moved import and a reload replace the Program in three different ways, each with the graph active.
// @evidence contracts/testing.md#execution-ownership In-process resident state over a temporary project; the test closes it and starts no native binary.
func TestCheckServeReleasesPreviousProgramBeforeChecking(t *testing.T) {
  // A collection scans the frame it interrupts in a running goroutine without a
  // stack map, so another test could keep a dead object alive.
  runAlone(t)
  root := seedLintProject(t, "import { alpha } from \"./alpha\";\nexport const main: number = alpha();\n")
  main := filepath.Join(root, "src", "main.ts")
  alpha := filepath.Join(root, "src", "alpha.ts")
  beta := filepath.Join(root, "src", "beta.ts")
  writeFile(t, alpha, "export function alpha(): number {\n  return 1;\n}\n")
  writeFile(t, beta, "export const beta = 1;\n")
  seedLintRules(t, root, map[string]string{"typescript/await-thenable": "error"})
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  base, err := parseFixtureFlags("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  state := &residentCheckState{}
  defer state.close()
  if first := state.run(base, false); first.Status != 0 {
    t.Fatalf("initial check failed: %#v", first)
  }
  if state.graph == nil || state.graph.nodes == nil {
    t.Fatal("the type-aware rule must build the dependency graph")
  }

  cycle := func(label string, request serveCheckRequest, want int) {
    t.Helper()
    previous := weak.Make(state.program.tsProgram)
    queried, released := false, false
    state.program.incremental.BeforeQuery = func() {
      queried = true
      runtime.GC()
      released = previous.Value() == nil
    }
    if previous.Value() == nil {
      t.Fatalf("%s: the checked generation must be held between cycles", label)
    }
    reply := state.run(base, state.apply(request))
    if !queried || !released {
      t.Fatalf("%s: queried=%v, previous Program released=%v", label, queried, released)
    }
    if reply.Telemetry.CheckedFiles != want {
      t.Fatalf("%s: checked %d files, want %d", label, reply.Telemetry.CheckedFiles, want)
    }
    var out, errOut bytes.Buffer
    code := checkFixture(args, &out, &errOut)
    if reply.Status != code || reply.Stdout != out.String() || reply.Stderr != errOut.String() {
      t.Fatalf("%s: resident/cold mismatch\nresident=%#v\ncold=(%d,%q,%q)", label, reply, code, out.String(), errOut.String())
    }
  }

  writeFile(t, alpha, "export function alpha(): number {\n  return 2;\n}\n")
  cycle("in-place edit", serveCheckRequest{Changed: []string{alpha}}, 1)
  writeFile(t, main, "import { alpha } from \"./alpha\";\nimport \"./beta\";\nexport const main: number = alpha();\n")
  cycle("moved import", serveCheckRequest{Changed: []string{main}}, 2)
  writeFile(t, alpha, "export function alpha(): number {\n  return 3;\n}\n")
  cycle("reload", serveCheckRequest{Invalidate: true, Changed: []string{alpha}}, 1)
  if reply := state.run(base, state.apply(serveCheckRequest{})); reply.Telemetry.CheckedFiles != 0 {
    t.Fatalf("a cycle without changes checked %d files", reply.Telemetry.CheckedFiles)
  }
}
