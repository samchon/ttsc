package compiler_test

import (
  "bytes"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRefreshesModeAdvice verifies that a copied diagnostic
// follows the current CommonJS package even after another copy (#3368).
//
//  1. Import an ES module from a CommonJS source and copy its diagnostic
//     through an unrelated edit. Save that second generation.
//  2. Introduce a nearer manifest, then specify CommonJS explicitly.
//  3. Remove the nearer manifest. Compare each answer with a fresh check
//     and restore the saved generation with and without private proofs.
//
// @evidence contracts/testing.md#behavioral-verification The host checks a real import over four package states. A second diagnostic client restores the copied report from build information.
// @evidence contracts/testing.md#independent-expectations A fresh upstream command decides the complete output. The authored manifests determine which path the restored message can name.
// @evidence contracts/testing.md#distinguishing-cases A change of path keeps the message key. An explicit type changes it. The unchanged case checks no files and stale advice checks only its importer.
// @evidence contracts/testing.md#execution-ownership The Go unit uses an in-memory compiler host and in-process upstream commands.
func TestResidentCompilationRefreshesModeAdvice(t *testing.T) {
  const anchor = "/project/state.tsbuildinfo"
  const root = "/project/package.json"
  const local = "/project/src/package.json"
  for _, tc := range []struct {
    name, source string
    code         int32
    private      bool
  }{
    {"a.ts", "import { Value } from './value.mjs'; export { Value };", 1479, false},
    {"b.tsx", "import type { Value } from './value.mjs'; export type T = Value;", 1541, true},
  } {
    t.Run(tc.name, func(t *testing.T) {
      project := newResidentProject(t, []string{"--module", "node16", "--moduleResolution", "node16"})
      // A folding disk adds private spelling proofs even for a single import.
      project.disk.folds = tc.private
      project.configure(`"noEmit":true,"declaration":false,"jsx":"preserve"`)
      project.disk.write(root, "{}")
      project.disk.write("/project/src/"+tc.name, tc.source)
      project.disk.write("/project/src/value.mts", "export class Value {}")
      project.edit("src/other.ts", 0)
      initial := project.compile("root manifest", ResidentChange{})
      if !strings.Contains(initial.Output, root) {
        t.Fatalf("missing root package advice: %q", initial.Output)
      }
      var state ResidentDiagnostics
      state.Diagnostics(t.Context(), project.program())
      change := ResidentChange{Complete: true, Paths: []string{project.edit("src/other.ts", 1)}}
      copied := project.compile("copy", change)
      if copied.Checked != 1 || copied.Output != initial.Output {
        t.Fatalf("unrelated edit checked %d files: %q", copied.Checked, copied.Output)
      }
      state.Diagnostics(t.Context(), project.program())
      saved, err := state.WriteBuildInfo(t.Context(), anchor)
      if err != nil || len(saved) == 0 || bytes.Contains(saved, []byte{'\n'}) != tc.private {
        t.Fatalf("private=%v: wrote %d bytes, error %v", tc.private, len(saved), err)
      }
      restore := func(stage, manifest string, checked int) {
        t.Helper()
        program := project.program()
        var restored ResidentDiagnostics
        if !restored.LoadBuildInfo(program.CommandLine(), program.Host(), anchor, saved) {
          t.Fatalf("%s: declined snapshot", stage)
        }
        found := restored.Diagnostics(t.Context(), program)
        if len(found) != 1 || found[0].Code() != tc.code || len(found[0].MessageChain()) != 1 {
          t.Fatalf("%s: unexpected diagnostics %v", stage, found)
        }
        advice := found[0].MessageChain()[0].String()
        if manifest == "" && strings.Contains(advice, "/project/") || manifest != "" && !strings.Contains(advice, manifest) {
          t.Errorf("%s: unexpected advice %q", stage, advice)
        }
        if restored.Checked() != checked {
          t.Errorf("%s: checked %v, want %d files", stage, restored.CheckedPaths(), checked)
        }
      }
      restore("unchanged", root, 0)
      project.disk.write(local, "{}")
      nearer := project.compile("nearer manifest", ResidentChange{Invalidate: true})
      if !strings.Contains(nearer.Output, local) || nearer.Checked != 1 {
        t.Errorf("nearer manifest checked %d files: %q", nearer.Checked, nearer.Output)
      }
      restore("nearer manifest", local, 1)
      project.disk.write(local, `{"type":"commonjs"}`)
      project.compile("explicit type", ResidentChange{Invalidate: true})
      restore("explicit type", "", 1)
      delete(project.disk.files, local)
      project.compile("restore root", ResidentChange{Invalidate: true})
      restore("restore root", root, 0)
    })
  }
}
