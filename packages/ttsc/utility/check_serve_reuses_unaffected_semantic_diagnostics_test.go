package utility

import (
  "path/filepath"
  "testing"
)

// TestCheckServeReusesUnaffectedSemanticDiagnostics verifies the utility
// host's resident check carries per-file semantic diagnostics across edits and
// still answers exactly what one-shot check answers (#2011).
//
// The driver test owns the reuse proof by diagnostic identity; this case pins
// the host's wiring through its telemetry and the reply through a cold check,
// including an edit whose effect crosses an import.
//
//  1. Run a cycle over independent erroneous files and an importer whose error
//     depends on a provider; require incremental telemetry and a cold match.
//  2. Edit an independent file and retype the provider; require reuse
//     telemetry and a cold match after each, with the importer's error gone.
//
// @evidence contracts/testing.md#behavioral-verification Real checkServeState cycles report incrementalDiagnostics in telemetry and equal cold RunCheckWithIO after each edit; dropping the host's option or serving a stale importer fails an assertion.
// @evidence contracts/testing.md#independent-expectations Cold RunCheckWithIO is the oracle for each reply; the authored provider change makes the importer's TS2322 disappear.
// @evidence contracts/testing.md#distinguishing-cases An independent edit and an exported type change are separate cycles; TestCheckServeReloadsWhenProgramPluginLinked owns the AST-mutating host that keeps no session.
// @evidence contracts/testing.md#execution-ownership Drives checkServeState in the Go test process against a temporary project; no daemon process or built binary starts.
func TestCheckServeReusesUnaffectedSemanticDiagnostics(t *testing.T) {
  root := writeCheckServeProject(t, "export const alpha: number = 'alpha';\n")
  src := filepath.Join(root, "src")
  beta := filepath.Join(src, "beta.ts")
  provider := filepath.Join(src, "provider.ts")
  writeCheckServeFile(t, beta, "export const beta: number = 'beta';\n")
  writeCheckServeFile(t, provider, "export const value: number = 1;\n")
  writeCheckServeFile(t, filepath.Join(src, "importer.ts"),
    "import { value } from './provider';\nexport const text: string = value;\n")
  args := []string{"--cwd", root}
  base, ok := parseHostOptions("check-serve", args, nil, nil)
  if !ok {
    t.Fatal("check-serve options rejected")
  }
  base.noEmit = true
  state := &checkServeState{base: base}
  defer state.close()

  first := serveCheckLine(t, state, checkServeRequest{})
  if first.Status != 2 || !first.Telemetry.IncrementalDiagnostics {
    t.Fatalf("first cycle = %#v", first)
  }
  assertColdCheck(t, args, first)

  writeCheckServeFile(t, beta, "export const beta: boolean = 1;\n")
  edited := serveCheckLine(t, state, checkServeRequest{Changed: []string{beta}})
  if !edited.Telemetry.Reused || !edited.Telemetry.IncrementalDiagnostics || edited.Telemetry.ProgramLoads != 1 {
    t.Fatalf("independent edit = %#v", edited)
  }
  assertColdCheck(t, args, edited)

  writeCheckServeFile(t, provider, "export const value: string = 'value';\n")
  retyped := serveCheckLine(t, state, checkServeRequest{Changed: []string{provider}})
  if !retyped.Telemetry.Reused || !retyped.Telemetry.IncrementalDiagnostics || retyped.Telemetry.ProgramLoads != 1 {
    t.Fatalf("exported type change = %#v", retyped)
  }
  assertColdCheck(t, args, retyped)
}
