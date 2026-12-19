package linthost

import (
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestCheckLoadedProgramReadsTheBorrowedGeneration verifies that lint reads the
// supplied checker and ASTs even when the source on disk has moved.
//
//  1. Load a Program with a typed error rule and a syntax warning rule.
//  2. Repair the source on disk without updating that Program.
//  3. Require the same findings and rule proof on reuse, then replace the
//     compiler generation and require the repair to take effect.
//  4. Change the rule config and check with and without a checker lease.
//
// @evidence contracts/testing.md#behavioral-verification The lint engine runs its real typed and syntax rules on the borrowed compiler Program after the source on disk changed. The report contains actual rule config inputs without claiming to have read compiler source bytes.
// @evidence contracts/testing.md#independent-expectations Awaiting a number triggers await-thenable, while a var declaration triggers no-var. Each expected severity is set in the authored lint config.
// @evidence contracts/testing.md#distinguishing-cases The on-disk source passes both rules, so reloading produces a different answer. Without a checker lease the typed check returns an error, and a syntax-only check still reports its warning.
// @evidence contracts/testing.md#execution-ownership The lint native runner owns the temporary project. The test closes each Program after its borrowed checks complete.
func TestCheckLoadedProgramReadsTheBorrowedGeneration(t *testing.T) {
  root := seedLintProject(t, "export async function run() { var value = 1; await value; }\n")
  seedLintRules(t, root, map[string]string{"typescript/await-thenable": "error", "no-var": "warn"})
  prog, diagnostics, err := loadProgram(root, "tsconfig.json", loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
  if err != nil || len(diagnostics) != 0 || prog == nil {
    t.Fatalf("load Program: diagnostics=%v err=%v", diagnostics, err)
  }
  defer prog.close()

  writeFile(t, filepath.Join(root, "src", "main.ts"), "export async function run() { await Promise.resolve(1); }\n")
  fs := osvfs.FS()
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  var state LoadedProgramCheckState
  result, err := state.CheckLoadedProgram(prog.tsProgram, prog.parsed, prog.checker, fs, args, LoadedProgramHistory{})
  if err != nil || len(result.Diagnostics) != 2 || len(result.UnknownRules) != 0 {
    t.Fatalf("borrowed check: result=%+v err=%v", result, err)
  }
  got := make(map[int32]bool, len(result.Diagnostics))
  for _, finding := range result.Diagnostics {
    got[finding.Code()] = finding.IsError()
  }
  typed, warning := ruleCode("typescript/await-thenable"), ruleCode("no-var")
  warningError, hasWarning := got[warning]
  if !got[typed] || !hasWarning || warningError {
    t.Fatalf("borrowed check did not preserve both severities: %v", got)
  }
  observed := result.Observations
  config := filepath.Join(root, "lint.config.json")
  if !observed.Complete || len(observed.InputObservations[config].NativePredicates) == 0 {
    t.Fatalf("borrowed lint config proof: %+v", observed)
  }
  source := filepath.Join(root, "src", "main.ts")
  if _, found := observed.InputObservations[source]; found {
    t.Fatalf("borrowed lint unexpectedly observed compiler source %s", source)
  }
  repeat, err := state.CheckLoadedProgram(prog.tsProgram, prog.parsed, prog.checker, fs, args, LoadedProgramHistory{})
  if err != nil || len(repeat.Diagnostics) != 2 || !repeat.Observations.Complete || state.engineBuilds != 1 ||
    state.fileCache.hits.Load() == 0 || len(repeat.Observations.InputObservations[config].NativePredicates) == 0 ||
    repeat.Observations.InputObservations[config].NativePredicates[0].Digest != observed.InputObservations[config].NativePredicates[0].Digest {
    t.Fatalf("repeated borrowed check: result=%+v engine builds=%d err=%v", repeat, state.engineBuilds, err)
  }
  repaired, diagnostics, err := loadProgram(root, "tsconfig.json", loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
  if err != nil || len(diagnostics) != 0 || repaired == nil {
    t.Fatalf("load repaired Program: diagnostics=%v err=%v", diagnostics, err)
  }
  defer repaired.close()
  clean, err := state.CheckLoadedProgram(repaired.tsProgram, repaired.parsed, repaired.checker, fs, args, LoadedProgramHistory{})
  if err != nil || len(clean.Diagnostics) != 0 || state.engineBuilds != 1 {
    t.Fatalf("repaired check: result=%+v engine builds=%d err=%v", clean, state.engineBuilds, err)
  }
  for _, file := range prog.userSourceFiles() {
    if _, retained := state.fileCache.lookup(file); retained {
      t.Fatalf("retained prior generation's source %s", file.FileName())
    }
  }

  unavailable, err := state.CheckLoadedProgram(prog.tsProgram, prog.parsed, nil, fs, args, LoadedProgramHistory{})
  if err == nil || !strings.Contains(err.Error(), "loaded Program has no checker") || len(unavailable.Diagnostics) != 0 {
    t.Fatalf("typed check without lease: result=%+v err=%v", unavailable, err)
  }

  seedLintRules(t, root, map[string]string{"no-var": "warn"})
  syntax, err := state.CheckLoadedProgram(prog.tsProgram, prog.parsed, nil, fs, args, LoadedProgramHistory{})
  if err != nil || state.engineBuilds != 2 || len(syntax.Diagnostics) != 1 || syntax.Diagnostics[0].Code() != warning || syntax.Diagnostics[0].IsError() ||
    !syntax.Observations.Complete || len(syntax.Observations.InputObservations[config].NativePredicates) == 0 ||
    syntax.Observations.InputObservations[config].NativePredicates[0].Digest == observed.InputObservations[config].NativePredicates[0].Digest {
    t.Fatalf("syntax check without lease: result=%+v err=%v", syntax, err)
  }
}
