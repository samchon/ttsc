//go:build windows

package configloaderscratch

import (
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
)

// TestIdentityTempBaseAcceptsAProjectRootStore verifies the record-store
// layouts the lint host's former copy of this selector covered: a store whose
// root is the project itself, a blocked identity child, and a store root that
// is a junction to another volume.
//
//  1. Select the identities child of a store rooted at the project, then
//     create and remove a loader there without changing the project
//     directory's timestamp.
//  2. Refuse an identities entry that is a file.
//  3. Refuse a store root that is a junction to another volume, when the
//     checkout supplies one.
//
// @evidence contracts/testing.md#behavioral-verification Calls IdentityTempBase on authored stores and performs a real MkdirTemp and RemoveAll below the selected base.
// @evidence contracts/testing.md#independent-expectations The authored identities directory resolved by filepath.EvalSymlinks and the project's stat before allocation give the expectations.
// @evidence contracts/testing.md#distinguishing-cases A project-root store is accepted, while a blocked identities file and a cross-volume store junction are refused.
// @evidence contracts/testing.md#execution-ownership This Windows Go unit calls the selector in-process on its own tree; cmd mklink /J only creates a junction fixture, and the cross-volume step runs only when the checkout lies on another volume.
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

  checkout, err := os.Getwd()
  if err != nil {
    t.Fatal(err)
  }
  if strings.EqualFold(filepath.VolumeName(checkout), filepath.VolumeName(root)) {
    return
  }
  otherPhysical, err := os.MkdirTemp(filepath.Clean(filepath.Join(checkout, "..", "..")), "ttsc-identity-junction-test-")
  if err != nil {
    t.Fatal(err)
  }
  t.Cleanup(func() {
    if err := os.RemoveAll(otherPhysical); err != nil {
      t.Errorf("remove cross-volume fixture: %v", err)
    }
  })
  if err := os.Mkdir(filepath.Join(otherPhysical, "identities"), 0o755); err != nil {
    t.Fatal(err)
  }
  alias := filepath.Join(root, "linked-cache-root")
  if out, err := exec.Command("cmd", "/c", "mklink", "/J", alias, otherPhysical).CombinedOutput(); err != nil {
    t.Fatalf("cross-volume mklink /J failed: %v: %s", err, out)
  }
  if got := IdentityTempBase(config, otherTemp, alias); got != "" {
    t.Fatalf("cross-volume store junction selected %q", got)
  }
}
