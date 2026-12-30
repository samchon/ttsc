package configloaderscratch

import (
  "os"
  "path/filepath"
  "testing"
)

// TestPrivateTempBaseExemptsOnlyTheAccountHome verifies that a marker in the
// account home does not refuse the temporary directory below it.
//
// 1. Mark a fixture home and select its temp directory with that home exempt and without an exemption.
// 2. Mark a directory between the home and the temp directory with each project marker and observe the refusal.
// 3. Place the config in the home itself and observe that the config directory stays a boundary.
//
// @evidence contracts/testing.md#behavioral-verification Calls privateTempBase and HoldsProjectMarker on authored directories and asserts the selected parent or the refusal.
// @evidence contracts/testing.md#independent-expectations The fixture defines which directories hold markers and which directory the exempt home is, so the expectation never depends on the real profile.
// @evidence contracts/testing.md#distinguishing-cases An exempt home marker, an unexempt one, every marker name and an ordinary file between the home and the temp directory, a config inside the home, and an unmarked and a marked directory for HoldsProjectMarker.
// @evidence contracts/testing.md#execution-ownership This Go unit exercises the selector in-process on its own temporary tree, without changing the environment or launching a process.
func TestPrivateTempBaseExemptsOnlyTheAccountHome(t *testing.T) {
  root, err := canonicalDirectory(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  home := filepath.Join(root, "home")
  temp := filepath.Join(home, "AppData", "Local", "Temp")
  project := filepath.Join(root, "project")
  for _, directory := range []string{temp, project} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  write := func(file string) {
    t.Helper()
    if err := os.WriteFile(file, []byte("{}\n"), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  write(filepath.Join(home, "package.json"))
  write(filepath.Join(project, "tsconfig.json"))
  config := filepath.Join(project, "lint.config.cjs")

  exempt := tempMachine{home: home, volumeOf: filepath.VolumeName}
  unexempt := tempMachine{volumeOf: filepath.VolumeName}

  if HoldsProjectMarker(temp) || !HoldsProjectMarker(home) {
    t.Fatal("marker detection does not follow the fixture")
  }
  if got := exempt.privateTempBase(config, temp); got != temp {
    t.Fatalf("exempt home selected %q, want %q", got, temp)
  }
  if got := unexempt.privateTempBase(config, temp); got != "" {
    t.Fatalf("unexempt home selected %q, want refusal", got)
  }
  for _, marker := range []string{
    ".git", "pnpm-workspace.yaml", "tsconfig.json", "jsconfig.json", "package.json", "go.mod", "go.work",
  } {
    between := filepath.Join(home, "AppData", marker)
    write(between)
    if got := exempt.privateTempBase(config, temp); got != "" {
      t.Errorf("%s below the home selected %q, want refusal", marker, got)
    }
    if err := os.Remove(between); err != nil {
      t.Fatal(err)
    }
  }
  write(filepath.Join(home, "AppData", "other.json"))
  if got := exempt.privateTempBase(config, temp); got != temp {
    t.Errorf("a file that marks no project selected %q, want %q", got, temp)
  }
  if got := exempt.privateTempBase(filepath.Join(home, "lint.config.cjs"), temp); got != "" {
    t.Fatalf("config in the home selected %q, want refusal", got)
  }
}
