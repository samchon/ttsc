//go:build windows

package configloaderscratch

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestIdentityTempBaseAcceptsAProjectRootStore verifies the record-store
// layouts the lint host's former copy of this selector covered: a store whose
// root is the project itself, and a blocked identity child.
//
//  1. Select the identities child of a store rooted at the project, then
//     create and remove a loader there without changing the project
//     directory's timestamp.
//  2. Refuse an identities entry that is a file.
//
// @evidence contracts/testing.md#behavioral-verification Calls IdentityTempBase on authored stores and performs a real MkdirTemp and RemoveAll below the selected base.
// @evidence contracts/testing.md#independent-expectations The authored identities directory resolved by filepath.EvalSymlinks and the project's stat before allocation give the expectations.
// @evidence contracts/testing.md#distinguishing-cases A project-root store is accepted, while a blocked identities file is refused.
// @evidence contracts/testing.md#execution-ownership This Windows Go unit calls the selector in-process on its own temporary tree.
func TestIdentityTempBaseAcceptsAProjectRootStore(t *testing.T) {
  root := t.TempDir()
  project := filepath.Join(root, "project")
  identity := filepath.Join(project, "identities")
  if err := os.MkdirAll(identity, 0o755); err != nil {
    t.Fatal(err)
  }
  config := filepath.Join(project, "lint.config.ts")
  otherTemp := `Z:\ttsc-test-temp`
  if strings.EqualFold(filepath.VolumeName(root), "Z:") {
    otherTemp = `Y:\ttsc-test-temp`
  }
  want, err := filepath.EvalSymlinks(identity)
  if err != nil {
    t.Fatal(err)
  }
  if got := IdentityTempBase(config, otherTemp, project); got != want {
    t.Fatalf("project-root store selected %q, want %q", got, want)
  }
  before, err := os.Stat(project)
  if err != nil {
    t.Fatal(err)
  }
  scratch, err := os.MkdirTemp(want, "ttsc-config-loader-")
  if err != nil {
    t.Fatal(err)
  }
  if err := os.RemoveAll(scratch); err != nil {
    t.Fatal(err)
  }
  after, err := os.Stat(project)
  if err != nil {
    t.Fatal(err)
  }
  if !before.ModTime().Equal(after.ModTime()) {
    t.Fatalf("project-root store moved the project timestamp: %v -> %v", before.ModTime(), after.ModTime())
  }

  blocked := filepath.Join(root, "blocked-cache")
  if err := os.Mkdir(blocked, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(blocked, "identities"), nil, 0o644); err != nil {
    t.Fatal(err)
  }
  if got := IdentityTempBase(config, otherTemp, blocked); got != "" {
    t.Fatalf("blocked identities selected %q", got)
  }
}
