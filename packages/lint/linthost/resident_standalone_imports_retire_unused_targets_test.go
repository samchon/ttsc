package linthost

import (
  "path/filepath"
  "testing"
)

// TestResidentStandaloneImportsRetireUnusedTargets verifies that check-serve
// stops refreshing an import after its final reader leaves (#3298).
//
//  1. Import one folder index from two files and remove one import at a time.
//  2. Restore an import, disable its rule and re-enable it.
//  3. Break the lint config while the Program stays warm, recover and then
//     fail a Program reload while the import is live.
//
// @evidence contracts/testing.md#behavioral-verification Standalone project requests perform real file edits, reload both configs and count directory listings and resolutions on the next unchanged request.
// @evidence contracts/testing.md#independent-expectations Both readers need the same parent listing and one index directory. Removing both imports or disabling the rule leaves no such requirement.
// @evidence contracts/testing.md#distinguishing-cases Keeping one reader must preserve the answer. Returning after retirement needs one resolution, while a failed reload has no active Program.
// @evidence contracts/testing.md#execution-ownership One temporary project and one in-process resident state own all cycles and counters.
func TestResidentStandaloneImportsRetireUnusedTargets(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  app := filepath.Join(root, "src", "app")
  first, second := filepath.Join(app, "first.ts"), filepath.Join(app, "second.ts")
  folder := filepath.Join(root, "src", "shared", "folder")
  rules, config := filepath.Join(root, "lint.config.json"), filepath.Join(root, "tsconfig.json")
  const source = "import '../shared/folder'; export {};\n"
  writeFile(t, first, source)
  writeFile(t, second, source)
  writeFile(t, filepath.Join(folder, "index.ts"), "export {};\n")
  writeFile(t, rules, boundaryRulesOfApp)
  writeFile(t, config, `{
    "compilerOptions": {"skipDefaultLibCheck":true,"lib":["ES2022"],"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","noEmit":true},
    "include": ["src/app"]
  }`)
  opts, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := &residentCheckState{}
  defer state.close()
  check := func(step string, targets, resolutions int, changed ...string) {
    t.Helper()
    var before importTargetWork
    if state.importTargets != nil {
      before = state.importTargets.work
    }
    if reply := state.cycle(opts, serveCheckRequest{Changed: changed}); reply.Status != 0 {
      t.Fatalf("%s: %s", step, reply.Stderr)
    }
    index := state.importTargets
    if got := index.work.resolutions - before.resolutions; got != resolutions {
      t.Errorf("%s: resolved %d imports, want %d", step, got, resolutions)
    }
    before = index.work
    if reply := state.cycle(opts, serveCheckRequest{}); reply.Status != 0 {
      t.Fatalf("%s unchanged: %s", step, reply.Stderr)
    }
    listed := index.work.listings - before.listings
    if targets == 0 && listed != 0 {
      t.Fatalf("%s: standalone check listed retired import directories %d times", step, listed)
    }
    if listed != 2*targets || index.work.resolutions != before.resolutions || len(index.targets) != targets || len(index.directories) != 2*targets {
      t.Fatalf("%s: listed %d, resolved %d, kept %d targets and %d directories, want %d, 0, %d and %d",
        step, listed, index.work.resolutions-before.resolutions, len(index.targets), len(index.directories), 2*targets, targets, 2*targets)
    }
  }
  check("two readers", 1, 1)
  writeFile(t, first, "export {};\n")
  check("one reader", 1, 0, first)
  writeFile(t, second, "export {};\n")
  check("last reader removed", 0, 0, second)
  writeFile(t, first, source)
  check("import restored", 1, 1, first)
  writeFile(t, rules, `{"rules":{"no-var":"error"}}`)
  check("rule disabled", 0, 0)
  writeFile(t, rules, boundaryRulesOfApp)
  check("rule restored", 1, 1)
  writeFile(t, rules, `{"rules":["no-var"]}`)
  if reply := state.cycle(opts, serveCheckRequest{}); reply.Status == 0 || state.program == nil ||
    state.importTargets == nil || len(state.importTargets.targets) != 0 || len(state.importTargets.directories) != 0 {
    t.Fatalf("invalid lint config should release the import while keeping the Program: %s", reply.Stderr)
  }
  writeFile(t, rules, boundaryRulesOfApp)
  check("lint config repaired", 1, 1)
  writeFile(t, config, "{")
  reply := state.cycle(opts, serveCheckRequest{Invalidate: true})
  if reply.Status == 0 || state.program != nil || state.importTargets != nil {
    t.Fatalf("failed reload returned status %d, retained Program %t, retained import index %t",
      reply.Status, state.program != nil, state.importTargets != nil)
  }
}
