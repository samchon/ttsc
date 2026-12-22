package driver

import (
  "crypto/sha256"
  "fmt"
  "path/filepath"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestLinkedCheckProofDoesNotSurviveInvalidation verifies that an external
// rule input may change on the same Program without rewriting compiler proof.
//
//  1. Report a rule-only file witness and publish the current graph.
//  2. Report a conflicting witness and require the graph to refuse proof.
//  3. Invalidate the linked answers, retain each registration's preparation,
//     report the new witness and publish again.
//
// @evidence contracts/testing.md#behavioral-verification The registered check reads a rule file through its scoped VFS. NewTransformGraph publishes the result, retains a conflicting input's failure, and publishes a fresh proof after check-only invalidation. The compiler observer stays unmodified.
// @evidence contracts/testing.md#independent-expectations Two authored rule-file contents provide the expected SHA-256 values. Neither is a compiler source or config input.
// @evidence contracts/testing.md#distinguishing-cases Matching rule and compiler generations preserve separate recorded input sets. Conflicting rule observations within one check differ from a changed input observed in a fresh check on the same Program.
// @evidence contracts/testing.md#execution-ownership The Go driver runner loads one ordinary temporary project and exercises in-process graph publication without a native child.
func TestLinkedCheckProofDoesNotSurviveInvalidation(t *testing.T) {
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["index.ts"]}`)
  write("index.ts", "export const value = 1;\n")
  file := write("lint.config.json", `{"rules":{"no-var":"warn"}}`)
  registry := pluginRegistry
  t.Cleanup(func() { pluginRegistry = registry })
  probe := &linkedCheckProofProbe{t: t, file: file}
  pluginRegistry = []any{probe, probe}
  t.Setenv(LinkedPluginsEnv, `[{"name":"first","stage":"check"},{"name":"second","stage":"check"}]`)
  t.Setenv(linkedCheckDiagnosticsEnv, "1")
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: diagnostics=%v err=%v", diagnostics, err)
  }
  defer program.Close()
  expect := func(digest string) {
    t.Helper()
    graph := NewTransformGraph(program, root)
    predicates := graph.InputObservations["lint.config.json"].NativePredicates
    if len(predicates) != 1 || predicates[0].Digest != digest || graph.InputProofFailures["lint.config.json"] != "" {
      t.Fatalf("unexpected linked graph proof: %v, failures %v", predicates, graph.InputProofFailures)
    }
  }
  program.Diagnostics()
  expect(linkedCheckProofDigest(`{"rules":{"no-var":"warn"}}`))
  updated := `{"rules":{"no-var":"error"}}`
  write("lint.config.json", updated)
  program.addLinkedCheckInputProof(linkedCheckProof(file, updated))
  if graph := NewTransformGraph(program, root); graph.InputProofFailures["lint.config.json"] != string(inputProofPredicateConflict) {
    t.Fatalf("linked conflict was lost: %v", graph.InputProofFailures)
  }
  program.InvalidateLinkedDiagnostics()
  probe.repeated = true
  program.Diagnostics()
  expect(linkedCheckProofDigest(updated))
  if _, failure := program.inputObserver.predicateProof(file); failure != inputProofUnobserved {
    t.Fatalf("rule input entered the compiler observer: %s", failure)
  }
}

type linkedCheckProofProbe struct {
  t        *testing.T
  file     string
  repeated bool
}

func (probe linkedCheckProofProbe) CheckDiagnostics(_ *Program, ctx PluginContext) []Diagnostic {
  state := ctx.CheckState()
  if state == nil || (!probe.repeated && *state != nil) || (probe.repeated && *state != ctx.Entry.Name) {
    probe.t.Fatalf("unexpected preparation for %s: %v", ctx.Entry.Name, state)
  }
  *state = ctx.Entry.Name
  source, ok := ctx.LinkedCheckFileSystem().ReadFile(shimtspath.RootedFilePathFromAbsolute(probe.file))
  if !ok {
    probe.t.Fatalf("cannot read linked rule input %s", probe.file)
  }
  ctx.ReportLinkedCheckInputProof(linkedCheckProof(probe.file, source))
  return nil
}

func linkedCheckProof(file, source string) LinkedCheckInputProof {
  physical := filepath.Clean(file)
  return LinkedCheckInputProof{Observations: map[string]TransformInputObservation{
    file: {NativePredicates: []NativeInputPredicate{{Version: 1, Kind: "file", Digest: linkedCheckProofDigest(source), IdentityStable: true, Realpath: &physical, Scope: "cache"}}},
  }}
}

func linkedCheckProofDigest(source string) string {
  return fmt.Sprintf("%x", sha256.Sum256([]byte(source)))
}
