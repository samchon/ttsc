package linthost

import (
  "bytes"
  "path/filepath"
  "runtime"
  "strings"
  "testing"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestCheckServeReloadKeepsUnchangedFiles verifies a resident check that must
// build its Program again builds it from the files it already parsed, keeps
// their diagnostics, and still answers what a cold check answers.
//
// An import that moves makes TypeScript-Go reconstruct the Program, and a file
// added or removed reaches the resident check as an invalidation. Both parsed
// every file again, and the new trees withdrew every file's diagnostic and
// lint-finding reuse. tsc's watch builds the next Program from the files it
// parsed, so only the new and the edited files are parsed. A file reused this
// way must still read the same text.
//
//  1. Load a Program with two erroneous files imported by an entry.
//  2. Add an import to one of them, which reconstructs the Program: the other
//     keeps its parsed file and its diagnostic object, and the reply equals a
//     cold check.
//  3. Import a new file from the entry and invalidate: the untouched file keeps
//     its parsed file and diagnostic object, the new file loads, the dropped
//     Program goes, and the reply equals a cold check.
//  4. Rewrite the untouched file without naming it and invalidate: it is parsed
//     again, and the reply equals a cold check.
//
// @evidence contracts/testing.md#behavioral-verification The real resident state answers each cycle; its Program's SourceFile and diagnostic pointers, a weak pointer to the dropped Program after a collection, and its replies, compared against a cold RunCheckWithIO, are the observed behavior.
// @evidence contracts/testing.md#independent-expectations A new import cannot be replaced in place and an invalidation cannot update, so both build a new Program; an untouched file reads its parsed text, so it is kept; a rewritten file does not.
// @evidence contracts/testing.md#distinguishing-cases A kept versus a re-parsed file separates lending from a cold build, and an unnamed rewrite separates text proof from trusting the request.
// @evidence contracts/testing.md#execution-ownership The Go test owns its temporary project and closes the state.
func TestCheckServeReloadKeepsUnchangedFiles(t *testing.T) {
  // A collection scans the frame it interrupts in a running goroutine without a
  // stack map, so another test could keep a dead object alive.
  runAlone(t)
  root := seedLintProject(t, "import \"./alpha\";\nimport \"./beta\";\n")
  src := filepath.Join(root, "src")
  main := filepath.Join(src, "main.ts")
  alpha := filepath.Join(src, "alpha.ts")
  beta := filepath.Join(src, "beta.ts")
  gamma := filepath.Join(src, "gamma.ts")
  writeFile(t, alpha, "export const alpha: number = \"alpha\";\nvar legacy = 1;\nJSON.stringify(legacy);\n")
  writeFile(t, beta, "export const beta: number = \"beta\";\n")
  writeFile(t, gamma, "export const gamma: string = 1;\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  base, err := parseFixtureFlags("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  state := &residentCheckState{}
  defer state.close()

  cold := func(label string, reply serveCheckResponse) {
    t.Helper()
    var out, errOut bytes.Buffer
    code := checkFixture(args, &out, &errOut)
    if reply.Status != code || reply.Stdout != out.String() || reply.Stderr != errOut.String() {
      t.Fatalf("%s: resident/cold mismatch\nresident=%#v\ncold=(%d,%q,%q)", label, reply, code, out.String(), errOut.String())
    }
  }
  file := func(name string) *shimast.SourceFile {
    t.Helper()
    want := filepath.ToSlash(name)
    for _, source := range state.program.tsProgram.SourceFiles() {
      if strings.EqualFold(string(source.FileName()), want) {
        return source
      }
    }
    t.Fatalf("the resident Program lacks %s", name)
    return nil
  }
  diagnosticOf := func(label, name string) *shimast.Diagnostic {
    t.Helper()
    var found []*shimast.Diagnostic
    for _, diagnostic := range state.program.programDiagnostics() {
      if diagnostic.File() != nil && filepath.Base(string(diagnostic.File().FileName())) == name {
        found = append(found, diagnostic)
      }
    }
    if len(found) != 1 {
      t.Fatalf("%s: %s diagnostics = %d, want 1", label, name, len(found))
    }
    return found[0]
  }

  first := state.run(base, false)
  cold("initial", first)
  alphaFile, alphaDiagnostic := file(alpha), diagnosticOf("initial", "alpha.ts")

  writeFile(t, beta, "import { alpha } from \"./alpha\";\nexport const beta: number = alpha;\n")
  rebuilt := state.run(base, state.apply(serveCheckRequest{Changed: []string{beta}}))
  if rebuilt.Telemetry.Reused || rebuilt.Telemetry.ProgramLoads != 2 {
    t.Fatalf("an added import should rebuild the Program: %#v", rebuilt.Telemetry)
  }
  cold("rebuilt Program", rebuilt)
  if file(alpha) != alphaFile {
    t.Fatal("the rebuilt Program parsed alpha.ts again")
  }
  if diagnosticOf("rebuilt Program", "alpha.ts") != alphaDiagnostic {
    t.Fatal("the rebuilt Program re-checked unchanged alpha.ts")
  }

  writeFile(t, main, "import \"./alpha\";\nimport \"./beta\";\nimport \"./gamma\";\n")
  dropped := weak.Make(state.program)
  reloaded := state.run(base, state.apply(serveCheckRequest{Invalidate: true, Changed: []string{main}}))
  if reloaded.Telemetry.Reused || reloaded.Telemetry.ProgramLoads != 3 {
    t.Fatalf("an invalidation should load the Program: %#v", reloaded.Telemetry)
  }
  cold("reloaded Program", reloaded)
  runtime.GC()
  if dropped.Value() != nil {
    t.Fatal("the dropped Program outlived the reload")
  }
  if file(alpha) != alphaFile {
    t.Fatal("the reload parsed alpha.ts again")
  }
  if diagnosticOf("reloaded Program", "alpha.ts") != alphaDiagnostic {
    t.Fatal("the reload re-checked unchanged alpha.ts")
  }
  diagnosticOf("reloaded Program", "gamma.ts")

  writeFile(t, alpha, "export const alpha: boolean = 1;\n")
  rewritten := state.run(base, state.apply(serveCheckRequest{Invalidate: true}))
  cold("rewritten source", rewritten)
  if file(alpha) == alphaFile {
    t.Fatal("a source rewritten on disk kept its old parse")
  }
}
