//go:build !js || !wasm

package linthost

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestAPathBelowARegularFileIsMissing verifies that an input whose parent is a
// regular file counts as missing on every system.
//
// POSIX refuses such a path with ENOTDIR instead of ENOENT. The lint host took
// that for an unreadable input, gave up its proof and listed the packages of the
// workspace again in every check (samchon/ttsc#3600).
//
//  1. Make a dependency a regular file and ask for its manifest with every
//     operation of the input reader. The proof stays complete.
//  2. Consult the manifest as workspace ownership does. It is recorded as missing.
//  3. Record it as a candidate without a manifest and check the membership twice.
//     The packages are listed once.
//  4. Put a package in place of the file. The packages are listed again.
//
// @evidence contracts/testing.md#behavioral-verification The input reader, the ownership record and the membership cache ask the file system themselves.
// @evidence contracts/testing.md#independent-expectations Nothing can stand below a regular file, so absence is known from the authored tree. The listings are counted.
// @evidence contracts/testing.md#distinguishing-cases Every operation asks on its own. A package in place of the file separates reuse from a membership that no longer looks.
// @evidence contracts/testing.md#execution-ownership One temporary tree and a supplied package listing. No process runs.
func TestAPathBelowARegularFileIsMissing(t *testing.T) {
  root := realProjectPath(t.TempDir())
  dependency := filepath.Join(root, "node_modules", "dep")
  manifest := filepath.Join(dependency, "package.json")
  writeFile(t, dependency, "not a package\n")

  newReader := func() *projectInputReader {
    return newProjectInputReader(newInputObservationFS(osvfs.FS()))
  }
  for name, ask := range map[string]func(*projectInputReader) error{
    "ReadFile": func(r *projectInputReader) error { _, err := r.ReadFile(manifest); return err },
    "Stat":     func(r *projectInputReader) error { _, err := r.Stat(manifest); return err },
    "Lstat":    func(r *projectInputReader) error { _, err := r.Lstat(manifest); return err },
    "Readlink": func(r *projectInputReader) error { _, err := r.Readlink(manifest); return err },
  } {
    reader := newReader()
    if err := ask(reader); err == nil {
      t.Errorf("%s found an entry below a regular file", name)
    }
    if reader.incomplete {
      t.Errorf("%s below a regular file withdrew the proof", name)
    }
  }
  targets := newImportTargets()
  targets.inputs = newReader()
  if listing := targets.read(filepath.Join(dependency, "lib")); !listing.missing || targets.inputs.incomplete {
    t.Errorf("an import target below a regular file is no missing directory: %+v", listing)
  }

  consulted := newConsultedWorkspaceInputs(nil)
  if _, err := consulted.Stat(manifest); err == nil {
    t.Fatal("the manifest exists")
  }
  if got := consulted.observed[manifest]; got != "missing" {
    t.Errorf("ownership recorded the manifest as %q", got)
  }

  listings := 0
  discovery := &pnpmDiscovery{list: func(string, []byte) (*pnpmPackageDiscovery, error) {
    listings++
    found := &pnpmPackageDiscovery{ManifestNames: []string{"package.json"}, Inputs: &pnpmDiscoveryInputs{}}
    found.Inputs.Candidates = map[string]struct {
      Manifest string
      Physical string
    }{dependency: {}}
    return found, nil
  }}
  acquire := func(want int) {
    t.Helper()
    if _, err := discovery.acquire("", root, nil, newReader()); err != nil {
      t.Fatal(err)
    }
    if listings != want {
      t.Errorf("the packages were listed %d times, want %d", listings, want)
    }
  }
  acquire(1)
  acquire(1)
  if err := os.Remove(dependency); err != nil {
    t.Fatal(err)
  }
  writeFile(t, manifest, "{}\n")
  acquire(2)
}
