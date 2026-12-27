package linthost

import (
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestResidentObservationsRetireUnclaimedImports verifies that a linked check
// publishes just the import directories its current findings need (#3236).
//
//  1. Resolve a folder index, then shadow it with a direct file.
//  2. Keep one of two readers, then remove the final reader.
//  3. Restore an import and disable the boundary rule without editing it.
//
// @evidence contracts/testing.md#behavioral-verification Check the installed source text after each import edit. Each borrowed check reports its own input predicates and leaves a reusable target index.
// @evidence contracts/testing.md#independent-expectations Both imports name the same folder. A direct file wins before its index. Without a reader neither directory supplies a rule answer.
// @evidence contracts/testing.md#distinguishing-cases Kept findings still require proof. A shadowed index, a retired import and an inactive rule must stop both listing and reporting the folder.
// @evidence contracts/testing.md#execution-ownership The unit owns a temporary project and borrows its in-process Program without launching a host.
func TestResidentObservationsRetireUnclaimedImports(t *testing.T) {
  root := realProjectPath(t.TempDir())
  app := filepath.Join(root, "src", "app")
  first, second := filepath.Join(app, "first.ts"), filepath.Join(app, "second.ts")
  shared := filepath.Join(root, "src", "shared")
  folder := filepath.Join(shared, "folder")
  config := filepath.Join(root, "lint.config.json")
  const source = "import '../shared/folder'; export {};\n"
  writeFile(t, first, source)
  writeFile(t, second, source)
  writeFile(t, filepath.Join(folder, "index.ts"), "export {};\n")
  writeFile(t, config, boundaryRulesOfApp)
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler","noLib":true},"include":["src/app"]}`)
  prog, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{forceNoEmit: true})
  if err != nil || len(diagnostics) != 0 || prog == nil {
    t.Fatalf("load: %v, diagnostics: %v", err, diagnostics)
  }
  defer prog.close()
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  var state LoadedProgramCheckState
  check := func(step string, directories, targets int) {
    t.Helper()
    before := 0
    if state.importTargets != nil {
      before = state.importTargets.work.listings
    }
    result, err := state.CheckLoadedProgram(prog.tsProgram, prog.parsed, nil, osvfs.FS(), args, LoadedProgramHistory{})
    if err != nil || !result.Observations.Complete {
      t.Fatalf("%s: %v, failures: %v", step, err, result.Observations.InputProofFailures)
    }
    for i, dir := range []string{shared, folder} {
      got := listingProof(result.Observations.InputObservations[dir]) != nil
      if got && i >= directories {
        t.Errorf("%s: retired import still observed at %s", step, dir)
      } else if !got && i < directories {
        t.Errorf("%s: missing import proof at %s", step, dir)
      }
    }
    index := state.importTargets
    if read := index.work.listings - before; read != directories || len(index.directories) != directories || len(index.targets) != targets {
      t.Errorf("%s: listed %d, retained %d directories and %d targets, want %d, %d and %d", step, read, len(index.directories), len(index.targets), directories, directories, targets)
    }
  }
  edit := func(name, text string) {
    t.Helper()
    writeFile(t, name, text)
    // A changed import can install a rebuilt Program and return false.
    prog.applyChange(name)
    if got := sourceText(prog.findSourceFile(name)); got != text {
      t.Fatalf("edited %s contains %q, want %q", name, got, text)
    }
  }
  check("index", 2, 1)
  check("warm index", 2, 1)
  writeFile(t, folder+".ts", "export {};\n")
  check("shadowed index", 1, 1)
  edit(first, "export {};\n")
  check("one reader", 1, 1)
  edit(second, "export {};\n")
  check("no readers", 0, 0)
  edit(first, source)
  check("restored import", 1, 1)
  writeFile(t, config, `{"rules":{"no-var":"error"}}`)
  check("rule disabled", 0, 0)
}
