package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestResidentCacheResolvesChangedSourceAliases verifies a change reaches the
// editor's warm Program when the notification names the same file on disk.
//
//  1. Acquire a Program for the existing main.ts and change its contents.
//  2. Send only the uppercase spelling.
//  3. Compare Program retention with the filesystem and check the edited source bytes.
//
// @evidence contracts/testing.md#behavioral-verification The actual LSP cache processes a changed source under an alternate case. The original Program wrapper survives an alias notification, an absent path evicts it, and the current compiler source contains the edited bytes.
// @evidence contracts/testing.md#independent-expectations A direct filesystem stat decides whether the authored alternate spelling exists. The test writes a literal edit and reads it back from the compiler source, with Program identity observed independently of change-selection logic.
// @evidence contracts/testing.md#distinguishing-cases The alternate spelling alone updates the source on a case-insensitive filesystem. A missing alternate path on a case-sensitive volume forces reacquisition. The check-serve telemetry test covers repeated notifications through the same applyChangedSources loop and counts actual updates.
// @evidence contracts/testing.md#execution-ownership Exercises residentProgramCache in the package Go test process with a real temporary project and compiler Program, without a launched editor or daemon.
func TestResidentCacheResolvesChangedSourceAliases(t *testing.T) {
  runBesideOthers(t)
  root := seedLintProject(t, "export const value = 1;\n")
  opts := &lspCommandOptions{cwd: root, tsconfig: filepath.Join(root, "tsconfig.json"), process: fixtureProcess}
  cache := newResidentProgramCache()
  defer cache.invalidate()
  warm, diags, _, err := cache.acquire(opts)
  if err != nil || warm == nil || len(diags) != 0 {
    t.Fatalf("initial Program: program=%v, diagnostics=%v, error=%v", warm != nil, diags, err)
  }

  source := filepath.Join(root, "src", "main.ts")
  alternate := filepath.Join(root, "src", "MAIN.ts")
  const edited = "export const value = 2;\n"
  writeFile(t, source, edited)
  _, aliasErr := os.Stat(alternate)
  if aliasErr != nil && !os.IsNotExist(aliasErr) {
    t.Fatal(aliasErr)
  }
  cache.applyChanges([]string{alternate}, nil)
  current, diags, _, err := cache.acquire(opts)
  if err != nil || current == nil || len(diags) != 0 {
    t.Fatalf("current Program: program=%v, diagnostics=%v, error=%v", current != nil, diags, err)
  }
  if (current == warm) != (aliasErr == nil) {
    t.Fatalf("Program reused = %v, alternate path stat = %v", current == warm, aliasErr)
  }
  if file := current.sourceFileByPath(source); file == nil || file.Text() != edited {
    t.Fatal("current Program is missing the edited source")
  }
}
