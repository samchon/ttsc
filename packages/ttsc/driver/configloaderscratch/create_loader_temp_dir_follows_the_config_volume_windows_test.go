//go:build windows

package configloaderscratch

import (
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
)

// TestCreateLoaderTempDirFollowsTheConfigVolume verifies the base order of the
// native config loaders' shared allocator on Windows, where the system
// temporary directory and the project often lie on different drives.
//
// A loader must sit on the config's volume: a cross-volume loader can express
// neither a tsconfig rootDir spanning both inputs nor a relative import of the
// config (#305). The banner, strip and lint loaders each selected their own
// bases, so the same project placed scratch differently per tool.
//
//  1. Use the invocation's identity directory for a cross-drive TEMP and for a
//     TEMP that contains the config, without changing the project directory.
//  2. Use an independent same-drive TEMP.
//  3. With a blocked identity directory and a disqualified platform temp, use
//     the installation's node_modules/.cache/ttsc/temp; once the platform
//     temp qualifies, use it.
//  4. Refuse a blocked node_modules/.cache and a project without an
//     installation, leaving the config directory untouched.
//  5. Use the private directory below a junction node_modules' physical
//     target, which the ESM runtime imports the loader from.
//
// @evidence contracts/testing.md#behavioral-verification Calls CreateLoaderTempDir on authored projects, drives, record stores and profiles, then asserts the created directory's parent or the refusal.
// @evidence contracts/testing.md#independent-expectations Each expected parent is an authored fixture directory resolved by filepath.EvalSymlinks or os.SameFile, and the project's stat and listing before allocation detect churn.
// @evidence contracts/testing.md#distinguishing-cases Cross-drive and ancestor TEMP with an identity directory, independent same-drive TEMP, a blocked identity directory with a disqualified and a qualified platform temp, a blocked cache, no installation, and a junction installation.
// @evidence contracts/testing.md#execution-ownership This Windows Go unit calls the allocator in-process on its own tree. It redirects only USERPROFILE through t.Setenv, and cmd mklink /J only creates a junction fixture.
func TestCreateLoaderTempDirFollowsTheConfigVolume(t *testing.T) {
  root, err := canonicalDirectory(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  project := filepath.Join(root, "project")
  modules := filepath.Join(project, "node_modules")
  recordRoot := filepath.Join(root, "cache")
  identity := filepath.Join(recordRoot, "identities")
  home := filepath.Join(root, "home")
  platform := filepath.Join(home, "AppData", "Local", "Temp")
  for _, directory := range []string{modules, identity, platform} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  // A project marker in a profile other than the account's own disqualifies
  // that profile's temp directory, the platform candidate.
  marker := filepath.Join(home, "package.json")
  if err := os.WriteFile(marker, []byte("{}\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  t.Setenv("USERPROFILE", home)
  config := filepath.Join(project, "banner.config.ts")
  otherTemp := `Z:\ttsc-test-temp`
  if strings.EqualFold(filepath.VolumeName(root), "Z:") {
    otherTemp = `Y:\ttsc-test-temp`
  }
  create := func(location, systemTemp, store string) string {
    t.Helper()
    directory, err := CreateLoaderTempDir(location, systemTemp, store, "ttsc-config-loader-")
    if err != nil {
      t.Fatal(err)
    }
    t.Cleanup(func() { _ = os.RemoveAll(directory) })
    return directory
  }
  parentIs := func(directory, want string) {
    t.Helper()
    actual, actualErr := os.Stat(filepath.Dir(directory))
    expected, expectedErr := os.Stat(want)
    if actualErr != nil || expectedErr != nil || !os.SameFile(actual, expected) {
      t.Fatalf("loader %q is not below %q: %v %v", directory, want, actualErr, expectedErr)
    }
  }
  stable := func(directory string, run func()) {
    t.Helper()
    before, err := os.Stat(directory)
    if err != nil {
      t.Fatal(err)
    }
    run()
    after, err := os.Stat(directory)
    if err != nil {
      t.Fatal(err)
    }
    if !before.ModTime().Equal(after.ModTime()) {
      t.Fatalf("%s timestamp changed: %v -> %v", directory, before.ModTime(), after.ModTime())
    }
  }

  for _, systemTemp := range []string{otherTemp, project, root} {
    stable(project, func() {
      created := create(config, systemTemp, recordRoot)
      if filepath.Dir(created) != identity {
        t.Fatalf("TEMP %q placed the loader at %q, want identities", systemTemp, created)
      }
      if err := os.RemoveAll(created); err != nil {
        t.Fatal(err)
      }
    })
  }
  if entries, err := os.ReadDir(identity); err != nil || len(entries) != 0 {
    t.Fatalf("identity scratch remains: %v, %v", entries, err)
  }

  separateTemp := filepath.Join(root, "separate-temp")
  if err := os.Mkdir(separateTemp, 0o755); err != nil {
    t.Fatal(err)
  }
  parentIs(create(config, separateTemp, recordRoot), separateTemp)

  blockedStore := filepath.Join(root, "blocked-cache")
  if err := os.Mkdir(blockedStore, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(blockedStore, "identities"), nil, 0o644); err != nil {
    t.Fatal(err)
  }
  installation, err := filepath.EvalSymlinks(modules)
  if err != nil {
    t.Fatal(err)
  }
  parentIs(create(config, otherTemp, blockedStore), filepath.Join(installation, ".cache", "ttsc", "temp"))
  if err := os.Remove(marker); err != nil {
    t.Fatal(err)
  }
  parentIs(create(config, otherTemp, blockedStore), platform)
  if err := os.WriteFile(marker, []byte("{}\n"), 0o644); err != nil {
    t.Fatal(err)
  }

  blocked := filepath.Join(root, "blocked")
  if err := os.MkdirAll(filepath.Join(blocked, "node_modules"), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(blocked, "node_modules", ".cache"), nil, 0o644); err != nil {
    t.Fatal(err)
  }
  if directory, err := CreateLoaderTempDir(filepath.Join(blocked, "banner.config.ts"), otherTemp, "", "ttsc-config-loader-"); err == nil {
    t.Fatalf("blocked cache placed the loader at %q", directory)
  }
  if entries, err := os.ReadDir(blocked); err != nil || len(entries) != 1 {
    t.Fatalf("blocked project changed: %v %v", entries, err)
  }
  // An installation above the test temp directory would legitimately hold the
  // loader, so the refusal is asserted only without one.
  bare := filepath.Join(root, "bare")
  if err := os.Mkdir(bare, 0o755); err != nil {
    t.Fatal(err)
  }
  if !installationAbove(bare) {
    if directory, err := CreateLoaderTempDir(filepath.Join(bare, "banner.config.ts"), otherTemp, "", "ttsc-config-loader-"); err == nil {
      t.Fatalf("a project without an installation placed the loader at %q", directory)
    }
    if entries, err := os.ReadDir(bare); err != nil || len(entries) != 0 {
      t.Fatalf("a project without an installation changed: %v %v", entries, err)
    }
  }

  realModules := filepath.Join(root, "real-installation", "node_modules")
  linked := filepath.Join(root, "linked")
  for _, directory := range []string{realModules, linked} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  junction := filepath.Join(linked, "node_modules")
  if out, err := exec.Command("cmd", "/c", "mklink", "/J", junction, realModules).CombinedOutput(); err != nil {
    t.Fatalf("mklink /J failed: %v: %s", err, out)
  }
  t.Cleanup(func() { _ = os.Remove(junction) })
  created := create(filepath.Join(linked, "banner.config.ts"), otherTemp, "")
  want, err := filepath.EvalSymlinks(filepath.Join(realModules, ".cache", "ttsc", "temp"))
  if err != nil {
    t.Fatal(err)
  }
  if filepath.Dir(created) != want {
    t.Fatalf("junction installation placed the loader at %q, want below %q", created, want)
  }
}

// installationAbove reports, without creating anything, whether a directory
// or one of its ancestors holds node_modules.
func installationAbove(directory string) bool {
  for ; ; directory = filepath.Dir(directory) {
    if info, err := os.Stat(filepath.Join(directory, "node_modules")); err == nil && info.IsDir() {
      return true
    }
    if filepath.Dir(directory) == directory {
      return false
    }
  }
}
