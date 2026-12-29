package main

import (
  "io"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "sync/atomic"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/tools/bridgetypes/authoredtypes"
)

// TestFacadesAreWrittenBesideTheirManifests verifies the generator finds each
// bridge by its manifest, and writes a facade only when every bridge has one.
//
// A generation that stopped halfway would leave facades of two states. The
// module path decides what a plugin imports, so a misplaced bridge must stop it.
//
//  1. Find a flat and a nested bridge. Refuse a misnamed one, an empty root and
//     an absent root.
//  2. Render both facades, and write them until none is stale.
//  3. Remove one manifest, spoil another, and require an error and no output of
//     the broken one.
//  4. Refuse a destination below a file.
//  5. Load a bridge outside every workspace, and visit every index of a
//     concurrent run once.
//
// @evidence contracts/testing.md#behavioral-verification Runs the steps around the loading of the bridges over real folders and reads the written files back through the gate that CI uses.
// @evidence contracts/testing.md#independent-expectations Bridge names, output paths and the reason of each refusal are written in the case.
// @evidence contracts/testing.md#distinguishing-cases A complete target precedes each single defect: a name, a folder, a manifest and a destination.
// @evidence contracts/testing.md#execution-ownership The Go unit checks two sources in memory and writes in its own temporary folder. It runs no command.
func TestFacadesAreWrittenBesideTheirManifests(t *testing.T) {
  root := t.TempDir()
  bridgeRoot, facadeRoot := filepath.Join(root, "bridge"), filepath.Join(root, "shim")
  write := func(name, text string) string {
    t.Helper()
    file := filepath.Join(root, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    return file
  }
  write("bridge/vfs/go.mod", "module "+bridgePrefix+"vfs\n\ngo 1.27\n")
  write("bridge/vfs/cachedvfs/go.mod", "module "+bridgePrefix+"vfs/cachedvfs\n\ngo 1.27\n")
  write("bridge/vfs/shim.go", "package vfs\n")
  if rels, err := discoverBridges(bridgeRoot); err != nil || !slices.Equal(rels, []string{"vfs", "vfs/cachedvfs"}) {
    t.Errorf("found the bridges %q (%v)", rels, err)
  }
  write("misnamed/vfs/go.mod", "module "+bridgePrefix+"other\n")
  if err := os.Mkdir(filepath.Join(root, "empty"), 0o755); err != nil {
    t.Fatal(err)
  }
  for name, want := range map[string]string{
    "misnamed": `must declare "` + bridgePrefix + `vfs"`,
    "empty":    "no bridge go.mod below",
    "absent":   "absent",
  } {
    if rels, err := discoverBridges(filepath.Join(root, name)); err == nil || !strings.Contains(err.Error(), want) {
      t.Errorf("%s bridges: %q (%v), want %q", name, rels, err, want)
    }
  }

  imports := authoredtypes.Packages{}
  bridges := []bridge{
    {rel: "vfs", pkg: imports.Check(t, bridgePrefix+"vfs", "package vfs\nfunc Open()\n")},
    {rel: "vfs/cachedvfs", pkg: imports.Check(t, bridgePrefix+"vfs/cachedvfs", "package cachedvfs\nfunc From()\n")},
  }
  write("shim/vfs/go.mod", "module "+facadePrefix+"vfs\n\ngo 1.27\n")
  nested := write("shim/vfs/cachedvfs/go.mod", "module "+facadePrefix+"vfs/cachedvfs\n\ngo 1.27\n")
  outputs, err := renderFacades(bridges, bridgeRoot, facadeRoot)
  var paths []string
  for _, output := range outputs {
    paths = append(paths, output.path)
  }
  want := []string{
    filepath.Join(facadeRoot, "vfs", outputName), filepath.Join(facadeRoot, "vfs", "go.mod"),
    filepath.Join(facadeRoot, "vfs", "cachedvfs", outputName), nested,
  }
  if err != nil || !slices.Equal(paths, want) {
    t.Fatalf("rendered %q (%v), want %q", paths, err, want)
  }
  if stale, err := staleFacades(facadeRoot, outputs); err != nil || !slices.Equal(stale, want) {
    t.Errorf("before the write %q are stale (%v), want all", stale, err)
  }
  if err := writeFacadesTo(outputs, io.Discard); err != nil {
    t.Fatal(err)
  }
  if stale, err := staleFacades(facadeRoot, outputs); err != nil || len(stale) != 0 {
    t.Errorf("after the write %q are stale (%v)", stale, err)
  }
  if stale, err := staleFacades(filepath.Join(root, "absent"), nil); err == nil {
    t.Errorf("an absent facade root has the stale facades %q", stale)
  }

  for _, spoil := range []struct {
    name  string
    apply func() error
    want  string
  }{
    {"another module", func() error { return os.WriteFile(nested, []byte("module example.com/other\n"), 0o644) }, "must declare module " + facadePrefix + "vfs/cachedvfs"},
    {"no manifest syntax", func() error { return os.WriteFile(nested, []byte("module (\n"), 0o644) }, "go.mod"},
    {"no manifest", func() error { return os.Remove(nested) }, "go.mod"},
  } {
    if err := spoil.apply(); err != nil {
      t.Fatal(err)
    }
    outputs, err := renderFacades(bridges, bridgeRoot, facadeRoot)
    if err == nil || !strings.Contains(err.Error(), spoil.want) || len(outputs) != 2 {
      t.Errorf("%s: %d outputs (%v), want 2 and %q", spoil.name, len(outputs), err, spoil.want)
    }
  }
  generic := imports.Check(t, bridgePrefix+"compiler", "package compiler\nfunc ResolveModuleName[T any](v T) {}\n")
  if outputs, err := renderFacades([]bridge{{rel: "compiler", pkg: generic}}, bridgeRoot, facadeRoot); err == nil || len(outputs) != 0 {
    t.Errorf("a bridge that cannot be spelled has %d outputs (%v)", len(outputs), err)
  }
  // Only one of the two paths has a root, so neither leads to the other.
  if manifest, err := facadeManifest(filepath.Join(facadeRoot, "vfs", "go.mod"), "vfs", "bridge", []string{bridgePrefix + "vfs"}); err == nil {
    t.Errorf("a bridge root beside no facade was written as %s", manifest)
  }

  occupied := write("occupied", "a file\n")
  for _, output := range []string{filepath.Join(occupied, "vfs", outputName), filepath.Join(root, "bridge")} {
    if err := writeFacadesTo([]facadeOutput{{path: output, source: []byte("package vfs\n")}}, io.Discard); err == nil {
      t.Errorf("a facade was written to %s", output)
    }
  }

  // The last value of a repeated variable is the one a process sees.
  if environment := standaloneModuleEnv(); environment[len(environment)-1] != "GOWORK=off" {
    t.Errorf("a bridge is loaded with %q", environment[len(environment)-1])
  }

  visits := make([]atomic.Int32, 32)
  concurrently(len(visits), func(index int) { visits[index].Add(1) })
  for index := range visits {
    if count := visits[index].Load(); count != 1 {
      t.Errorf("index %d was visited %d times", index, count)
    }
  }
}
