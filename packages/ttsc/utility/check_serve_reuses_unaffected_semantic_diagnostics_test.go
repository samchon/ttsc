package utility

import (
  "encoding/json"
  "fmt"
  "path/filepath"
  "runtime/metrics"
  "strings"
  "testing"
)

// TestCheckServeReusesUnaffectedSemanticDiagnostics verifies the utility
// host's resident check carries per-file semantic diagnostics across edits and
// still answers exactly what one-shot check answers (#2011).
//
// A resident check that asked each generation for every file's semantic
// diagnostics paid a cold type check on every watch cycle. The driver test
// owns the reuse proof by diagnostic identity; this case observes the host's
// cost: a cycle after an edit of a file nothing imports must not check an
// expensive unchanged file again.
//
//  1. Run a cycle over an expensive file, an independent erroneous file and an
//     importer whose error depends on a provider; require a cold match.
//  2. Edit the expensive file's comment, so the host must check it again, and
//     measure what that cycle allocates.
//  3. Edit the independent file: the cycle allocates under a third of that,
//     its telemetry reports incrementalDiagnostics, and the reply matches a
//     cold check.
//  4. Retype the provider: the importer's error goes, matching a cold check.
//
// @evidence contracts/testing.md#behavioral-verification Real checkServeState cycles over a temporary project; the Go runtime's own count of allocated heap bytes measures what each cycle cost, the telemetry is read as the protocol writes it, and cold RunCheckWithIO answers each reply.
// @evidence contracts/testing.md#independent-expectations The expensive file's own re-check, forced by editing it, calibrates the cost of checking it; an independent edit leaves it unaffected under tsc --watch's reference map, and a cold check is the oracle for each reply.
// @evidence contracts/testing.md#distinguishing-cases A host that checks every file again allocates for the independent edit about what it allocates for the expensive file's own edit, failing the one-third bound; the retyped provider fails a host that reuses the importer's stale error.
// @evidence contracts/testing.md#execution-ownership Drives checkServeState in the Go test process against a temporary project; no daemon process or built binary starts.
func TestCheckServeReusesUnaffectedSemanticDiagnostics(t *testing.T) {
  root := writeCheckServeProject(t, "export const alpha: number = 'alpha';\n")
  src := filepath.Join(root, "src")
  expensive := filepath.Join(src, "expensive.ts")
  beta := filepath.Join(src, "beta.ts")
  provider := filepath.Join(src, "provider.ts")
  writeCheckServeFile(t, expensive, expensiveCheckSource("first"))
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
  // serve answers one cycle and returns the heap bytes it allocated.
  serve := func(request checkServeRequest) (checkServeResponse, uint64) {
    t.Helper()
    before := allocatedHeapBytes()
    response := serveCheckLine(t, state, request)
    return response, allocatedHeapBytes() - before
  }

  // 1. A cold cycle.
  first, _ := serve(checkServeRequest{})
  if first.Status != 2 || !strings.Contains(first.Stderr, "importer.ts") {
    t.Fatalf("first cycle = %#v", first)
  }
  assertColdCheck(t, args, first)

  // 2. The expensive file's own edit checks it again.
  writeCheckServeFile(t, expensive, expensiveCheckSource("second"))
  own, ownCost := serve(checkServeRequest{Changed: []string{expensive}})
  if !own.Telemetry.Reused || own.Telemetry.ProgramLoads != 1 {
    t.Fatalf("expensive file edit = %#v", own)
  }

  // 3. An independent edit leaves it unchecked.
  writeCheckServeFile(t, beta, "export const beta: boolean = 1;\n")
  edited, editCost := serve(checkServeRequest{Changed: []string{beta}})
  if !edited.Telemetry.Reused || edited.Telemetry.ProgramLoads != 1 {
    t.Fatalf("independent edit = %#v", edited)
  }
  if editCost*3 > ownCost {
    t.Fatalf("an independent edit allocated %d bytes, not under a third of the %d bytes checking the unchanged expensive file again costs", editCost, ownCost)
  }
  if telemetry := wireTelemetry(t, edited); !strings.Contains(telemetry, `"incrementalDiagnostics":true`) {
    t.Fatalf("telemetry does not report carried diagnostics: %s", telemetry)
  }
  assertColdCheck(t, args, edited)

  // 4. A changed export reaches its importer.
  writeCheckServeFile(t, provider, "export const value: string = 'value';\n")
  retyped, _ := serve(checkServeRequest{Changed: []string{provider}})
  if !retyped.Telemetry.Reused || retyped.Telemetry.ProgramLoads != 1 {
    t.Fatalf("exported type change = %#v", retyped)
  }
  if strings.Contains(retyped.Stderr, "importer.ts") {
    t.Fatalf("the importer kept its error after the provider was retyped: %s", retyped.Stderr)
  }
  assertColdCheck(t, args, retyped)
}

// expensiveCheckSource returns a module whose type check instantiates long
// recursive tuple types, so checking it costs far more than parsing it; the
// comment varies the text without changing its declarations.
func expensiveCheckSource(comment string) string {
  var source strings.Builder
  fmt.Fprintf(&source, "// %s\n", comment)
  source.WriteString("type Build<N extends number, R extends unknown[] = []> =\n")
  source.WriteString("  R[\"length\"] extends N ? R : Build<N, [...R, N]>;\n")
  for n := 1; n <= 80; n++ {
    fmt.Fprintf(&source, "export const length%d: Build<%d>[\"length\"] = %d;\n", n, n, n)
  }
  return source.String()
}

// wireTelemetry returns a response's telemetry as the protocol writes it.
func wireTelemetry(t *testing.T, response checkServeResponse) string {
  t.Helper()
  data, err := json.Marshal(response.Telemetry)
  if err != nil {
    t.Fatal(err)
  }
  return string(data)
}

// allocatedHeapBytes reads the Go runtime's cumulative count of heap bytes
// allocated by this process.
func allocatedHeapBytes() uint64 {
  sample := []metrics.Sample{{Name: "/gc/heap/allocs:bytes"}}
  metrics.Read(sample)
  return sample[0].Value.Uint64()
}
