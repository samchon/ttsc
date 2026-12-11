package linthost

import (
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestCheckLoadedProgramReadsTheBorrowedGeneration verifies that lint reads the
// supplied checker and ASTs even when the source on disk has moved.
//
//  1. Load a Program with a typed error rule and a syntax warning rule.
//  2. Repair the source on disk without updating that Program.
//  3. Require both findings from the borrowed generation and check severity.
//
// @evidence contracts/testing.md#behavioral-verification The lint engine runs its real typed and syntax rules on the borrowed compiler Program after the source on disk changed.
// @evidence contracts/testing.md#independent-expectations Awaiting a number triggers await-thenable, while a var declaration triggers no-var. Each expected severity is set in the authored lint config.
// @evidence contracts/testing.md#distinguishing-cases The on-disk source passes both rules, so reloading produces a different answer. The typed case also fails if the borrower loses the supplied checker.
// @evidence contracts/testing.md#execution-ownership The lint native runner owns the temporary project. The test closes its only Program after the borrowed check completes.
func TestCheckLoadedProgramReadsTheBorrowedGeneration(t *testing.T) {
  root := seedLintProject(t, "export async function run() { var value = 1; await value; }\n")
  seedLintRules(t, root, map[string]string{"typescript/await-thenable": "error", "no-var": "warn"})
  prog, diagnostics, err := loadProgram(root, "tsconfig.json", loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
  if err != nil || len(diagnostics) != 0 || prog == nil {
    t.Fatalf("load Program: diagnostics=%v err=%v", diagnostics, err)
  }
  defer prog.close()

  writeFile(t, filepath.Join(root, "src", "main.ts"), "export async function run() { await Promise.resolve(1); }\n")
  result, err := CheckLoadedProgram(prog.tsProgram, prog.parsed, prog.checker, osvfs.FS(), []string{"--cwd", root, "--plugins-json", lintManifest(t)})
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
}
