package configloaderscratch

import (
  "os"
  "os/exec"
  "path/filepath"
  "runtime"
  "strings"
  "testing"
)

// TestInstallationTempSelectsThePrivateDirectory verifies the private
// directory every native owner falls back to when no system temporary
// directory qualifies.
//
// A project whose every system candidate is refused, such as a project at the
// Windows account home, failed or turned off each owner separately. The
// selector returns one verified node_modules/.cache/ttsc/temp, found from the
// config's physical directory as the JavaScript selector finds it.
//
//  1. Select it for a config below an installation, creating each component,
//     and get the same directory from the same-volume variant.
//  2. Reach the installation through a linked config directory, which only a
//     walk from the physical directory finds.
//  3. Refuse a linked .cache and a file at .cache/ttsc without writing through
//     them.
//  4. Find nothing inside a tree without an installation.
//  5. On Windows with a checkout on another volume, select a junction
//     installation there, which the same-volume variant refuses.
//
// @evidence contracts/testing.md#behavioral-verification Calls InstallationTemp and SameVolumeInstallationTemp on authored trees and asserts the created directory or the refusal.
// @evidence contracts/testing.md#independent-expectations The documented node_modules/.cache/ttsc/temp layout below the fixture's own installation and its links and files define every expected result.
// @evidence contracts/testing.md#distinguishing-cases A nested config, a config reached through a directory link, a linked .cache, a blocked .cache/ttsc, a tree without an installation, and a cross-volume junction installation that only the unrestricted selector accepts.
// @evidence contracts/testing.md#execution-ownership This Go unit exercises the selector in-process on its own temporary tree. On Windows the fixture creates a junction through cmd mklink /J, which does not execute the behavior under test.
func TestInstallationTempSelectsThePrivateDirectory(t *testing.T) {
  root, err := canonicalDirectory(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  project := filepath.Join(root, "project")
  nested := filepath.Join(project, "packages", "app")
  for _, directory := range []string{filepath.Join(project, "node_modules"), nested} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  want := filepath.Join(project, "node_modules", ".cache", "ttsc", "temp")

  if got := InstallationTemp(filepath.Join(nested, "banner.config.ts")); got != want {
    t.Fatalf("nested config selected %q, want %q", got, want)
  }
  if entry, err := os.Lstat(want); err != nil || !entry.IsDir() {
    t.Fatalf("private directory was not created: %v", err)
  }
  if got := SameVolumeInstallationTemp(filepath.Join(nested, "banner.config.ts")); got != want {
    t.Fatalf("same-volume variant selected %q, want %q", got, want)
  }

  alias := filepath.Join(root, "alias")
  linkDirectory(t, nested, alias)
  if got := InstallationTemp(filepath.Join(alias, "banner.config.ts")); got != want {
    t.Fatalf("linked config directory selected %q, want %q", got, want)
  }

  linked := filepath.Join(root, "linked")
  source := filepath.Join(root, "source")
  for _, directory := range []string{filepath.Join(linked, "node_modules"), source} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  linkDirectory(t, source, filepath.Join(linked, "node_modules", ".cache"))
  if got := InstallationTemp(filepath.Join(linked, "banner.config.ts")); got != "" {
    t.Fatalf("linked .cache selected %q, want refusal", got)
  }
  if entries, err := os.ReadDir(source); err != nil || len(entries) != 0 {
    t.Fatalf("linked .cache target was written: %v %v", entries, err)
  }

  blocked := filepath.Join(root, "blocked")
  if err := os.MkdirAll(filepath.Join(blocked, "node_modules", ".cache"), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(blocked, "node_modules", ".cache", "ttsc"), []byte("x"), 0o644); err != nil {
    t.Fatal(err)
  }
  if got := InstallationTemp(filepath.Join(blocked, "banner.config.ts")); got != "" {
    t.Fatalf("blocked .cache/ttsc selected %q, want refusal", got)
  }

  // Without its own installation the tree never gains one; any result can
  // only come from an installation above the fixture.
  bare := filepath.Join(root, "bare")
  if err := os.Mkdir(bare, 0o755); err != nil {
    t.Fatal(err)
  }
  if got := InstallationTemp(filepath.Join(bare, "banner.config.ts")); strings.HasPrefix(got, root+string(filepath.Separator)) {
    t.Fatalf("tree without an installation selected %q", got)
  }
  if entries, err := os.ReadDir(bare); err != nil || len(entries) != 0 {
    t.Fatalf("tree without an installation was written: %v %v", entries, err)
  }

  // A junction installation on another volume holds the private directory,
  // but not for scratch that must share the config's volume. Only a checkout
  // on another volume than the test temp directory supplies one.
  if runtime.GOOS != "windows" {
    return
  }
  checkout, err := os.Getwd()
  if err != nil {
    t.Fatal(err)
  }
  if strings.EqualFold(filepath.VolumeName(checkout), filepath.VolumeName(root)) {
    return
  }
  other, err := os.MkdirTemp(filepath.Clean(filepath.Join(checkout, "..", "..")), "ttsc-installation-volume-test-")
  if err != nil {
    t.Fatal(err)
  }
  t.Cleanup(func() {
    if err := os.RemoveAll(other); err != nil {
      t.Errorf("remove cross-volume fixture: %v", err)
    }
  })
  if err := os.Mkdir(filepath.Join(other, "node_modules"), 0o755); err != nil {
    t.Fatal(err)
  }
  crossed := filepath.Join(root, "crossed")
  if err := os.Mkdir(crossed, 0o755); err != nil {
    t.Fatal(err)
  }
  linkDirectory(t, filepath.Join(other, "node_modules"), filepath.Join(crossed, "node_modules"))
  location := filepath.Join(crossed, "banner.config.ts")
  if got := InstallationTemp(location); !strings.HasPrefix(got, other+string(filepath.Separator)) {
    t.Fatalf("cross-volume installation selected %q, want below %q", got, other)
  }
  if got := SameVolumeInstallationTemp(location); got != "" {
    t.Fatalf("same-volume variant selected a cross-volume installation: %q", got)
  }
}

// linkDirectory creates a directory link at path: a junction on Windows, which
// needs no privilege, and a symbolic link elsewhere.
func linkDirectory(t *testing.T, target, path string) {
  t.Helper()
  if runtime.GOOS == "windows" {
    if out, err := exec.Command("cmd", "/c", "mklink", "/J", path, target).CombinedOutput(); err != nil {
      t.Fatalf("mklink /J failed: %v: %s", err, out)
    }
    t.Cleanup(func() { _ = os.Remove(path) })
    return
  }
  if err := os.Symlink(target, path); err != nil {
    t.Fatal(err)
  }
}
