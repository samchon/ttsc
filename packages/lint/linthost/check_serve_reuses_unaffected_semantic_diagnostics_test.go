package linthost

import (
  "bytes"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestCheckServeReusesUnaffectedSemanticDiagnostics verifies a resident
// check-serve cycle re-checks only the files an edit affects and still reports
// exactly what a cold check reports (#2011).
//
// Before #2011 every cycle recomputed every file's semantic diagnostics on a
// new checker, which costs a cold type check per edit on a large Program. Each
// diagnostic upstream reuses is the identical object across generations, so
// pointer identity proves reuse and a fresh object proves a re-check.
//
//  1. Load a Program with two independent erroneous files and an importer
//     whose error depends on a provider's declared type.
//  2. Edit one independent file: only its diagnostic is a new object, the
//     others are the previous cycle's objects, and the reply equals a cold
//     check.
//  3. Change the provider's exported type: the importer is re-checked and its
//     error disappears, the unrelated file keeps its object, and the reply
//     equals a cold check.
//  4. Add an import, which rebuilds the Program: the reply, whose summary
//     groups alpha.ts's TypeScript and lint errors by file, equals a cold
//     check, and every diagnostic points at the current SourceFile.
//
// @evidence contracts/testing.md#behavioral-verification Drives residentCheckState.run/apply over real files and compares each reply with RunCheckWithIO, while programDiagnostics exposes the generation's diagnostic objects.
// @evidence contracts/testing.md#independent-expectations Which files are affected follows from the authored import graph: independent files share no reference, and the importer reads the provider's exported type. Cold one-shot checks supply the expected text.
// @evidence contracts/testing.md#distinguishing-cases An independent edit keeps every other object; an exported type change re-checks its importer and removes that error while the unrelated file stays reused; a rebuilt Program must not reuse diagnostics of re-parsed files. A lost reuse, a stale importer or a stale SourceFile each fail a different assertion.
// @evidence contracts/testing.md#execution-ownership Whitebox Go unit in package linthost over one temporary project; no daemon, stdin framing or built binary starts.
func TestCheckServeReusesUnaffectedSemanticDiagnostics(t *testing.T) {
  runBesideOthers(t)
  root := seedLintProject(t, "import \"./alpha\";\nimport \"./beta\";\nimport \"./importer\";\n")
  src := filepath.Join(root, "src")
  alpha := filepath.Join(src, "alpha.ts")
  beta := filepath.Join(src, "beta.ts")
  provider := filepath.Join(src, "provider.ts")
  importer := filepath.Join(src, "importer.ts")
  writeFile(t, alpha, "export const alpha: number = \"alpha\";\nvar legacy = 1;\nJSON.stringify(legacy);\n")
  writeFile(t, beta, "export const beta: number = \"beta\";\n")
  writeFile(t, provider, "export const value: number = 1;\n")
  writeFile(t, importer, "import { value } from \"./provider\";\nexport const text: string = value;\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  base, err := parseSubcommandFlagsWithIO("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  state := &residentCheckState{}
  defer state.close()

  cold := func(label string, reply serveCheckResponse) {
    t.Helper()
    var out, errOut bytes.Buffer
    code := RunCheckWithIO(args, &out, &errOut)
    if reply.Status != code || reply.Stdout != out.String() || reply.Stderr != errOut.String() {
      t.Fatalf("%s: resident/cold mismatch\nresident=%#v\ncold=(%d,%q,%q)", label, reply, code, out.String(), errOut.String())
    }
  }
  byFile := func() map[string][]*shimast.Diagnostic {
    out := map[string][]*shimast.Diagnostic{}
    for _, diagnostic := range state.program.programDiagnostics() {
      if diagnostic.File() != nil {
        name := filepath.Base(string(diagnostic.File().FileName()))
        out[name] = append(out[name], diagnostic)
      }
    }
    return out
  }
  single := func(label string, diagnostics map[string][]*shimast.Diagnostic, name string) *shimast.Diagnostic {
    t.Helper()
    if len(diagnostics[name]) != 1 {
      t.Fatalf("%s: %s diagnostics = %d, want 1", label, name, len(diagnostics[name]))
    }
    return diagnostics[name][0]
  }

  first := state.run(base, false)
  cold("initial", first)
  initial := byFile()
  alphaInitial := single("initial", initial, "alpha.ts")
  betaInitial := single("initial", initial, "beta.ts")
  importerInitial := single("initial", initial, "importer.ts")

  writeFile(t, beta, "export const beta: boolean = 1;\n")
  edited := state.run(base, state.apply(serveCheckRequest{Changed: []string{beta}}))
  cold("independent edit", edited)
  if edited.Telemetry.ProgramLoads != 1 || !edited.Telemetry.Reused {
    t.Fatalf("independent edit telemetry = %#v", edited.Telemetry)
  }
  afterEdit := byFile()
  if single("independent edit", afterEdit, "alpha.ts") != alphaInitial {
    t.Fatal("independent edit re-checked alpha.ts")
  }
  if single("independent edit", afterEdit, "importer.ts") != importerInitial {
    t.Fatal("independent edit re-checked importer.ts")
  }
  betaEdited := single("independent edit", afterEdit, "beta.ts")
  if betaEdited == betaInitial || betaEdited.String() == betaInitial.String() {
    t.Fatalf("beta.ts kept its stale diagnostic: %s", betaEdited.String())
  }

  writeFile(t, provider, "export const value: string = \"value\";\n")
  retyped := state.run(base, state.apply(serveCheckRequest{Changed: []string{provider}}))
  cold("exported type change", retyped)
  afterRetype := byFile()
  if len(afterRetype["importer.ts"]) != 0 {
    t.Fatalf("importer.ts kept a stale error: %s", afterRetype["importer.ts"][0].String())
  }
  if single("exported type change", afterRetype, "alpha.ts") != alphaInitial {
    t.Fatal("exported type change re-checked unrelated alpha.ts")
  }

  writeFile(t, beta, "import { value } from \"./provider\";\nexport const beta: boolean = value;\n")
  rebuilt := state.run(base, state.apply(serveCheckRequest{Changed: []string{beta}}))
  if rebuilt.Telemetry.Reused {
    t.Fatalf("an added import should rebuild the Program: %#v", rebuilt.Telemetry)
  }
  cold("rebuilt Program", rebuilt)
  for name, diagnostics := range byFile() {
    for _, diagnostic := range diagnostics {
      if state.program.tsProgram.GetSourceFile(diagnostic.File().FileName()) != diagnostic.File() {
        t.Fatalf("%s diagnostic points at a previous generation's SourceFile", name)
      }
    }
  }
}
