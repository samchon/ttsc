package linthost

import (
  "path/filepath"
  "testing"
)

// TestResidentStandaloneImportsRememberConfirmedTargets verifies that a
// change to one import costs other readers one confirmation (#3303).
//
//  1. Check two sources that read separate missing scripts.
//  2. Create the second script. Require only its importer to run again and
//     both entries to stand under the new index version.
//  3. Repeat without changes, then create the first script.
//
// @evidence contracts/testing.md#behavioral-verification Standalone cycles refresh the import index and run the boundary rule over the same parsed files.
// @evidence contracts/testing.md#independent-expectations Each script has one reader. Only the new script changes an answer. The saved version is evidence of reuse, not a timing estimate.
// @evidence contracts/testing.md#distinguishing-cases The quiet cycle keeps both answers. Moving the previously confirmed target must still retire its old reader and run the rule.
// @evidence contracts/testing.md#execution-ownership This Go unit owns a temporary project and a single in-process resident host.
func TestResidentStandaloneImportsRememberConfirmedTargets(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  app, shared := filepath.Join(root, "src", "app"), filepath.Join(root, "src", "shared")
  first, second := filepath.Join(app, "first.ts"), filepath.Join(app, "second.ts")
  writeFile(t, first, "// @ts-ignore\nimport '../shared/first'; export {};\n")
  writeFile(t, second, "// @ts-ignore\nimport '../shared/second'; export {};\n")
  writeFile(t, filepath.Join(root, "lint.config.json"), boundaryRulesOfApp)
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{
    "compilerOptions": {"skipDefaultLibCheck":true,"lib":["ES2022"],"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","noEmit":true},
    "include": ["src/app"]
  }`)
  opts, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  state := &residentCheckState{}
  defer state.close()
  check := func(step string, runs int64, version uint64) {
    t.Helper()
    before := state.fileCache.observedRuns.Load()
    if reply := state.cycle(opts, serveCheckRequest{}); reply.Status != 0 {
      t.Fatalf("%s: %s", step, reply.Stderr)
    }
    if got := state.fileCache.observedRuns.Load() - before; got != runs || state.importTargets.version != version {
      t.Fatalf("%s: got %d walks at version %d, want %d at %d", step, got, state.importTargets.version, runs, version)
    }
  }
  target := func(file string) *importTarget {
    t.Helper()
    entry, ok := state.fileCache.lookup(state.program.sourceFileByPath(file))
    if !ok || entry.observedIndex != state.importTargets || len(entry.observedTargets) != 1 || entry.observedTargets[0].readers != 1 {
      t.Fatalf("%s: expected one retained import with one reader", file)
    }
    if entry.observedVersion != state.importTargets.version {
      t.Fatalf("unchanged import retained an old index version: %d, want %d", entry.observedVersion, state.importTargets.version)
    }
    return entry.observedTargets[0]
  }
  check("initial", 2, 0)
  a, b := target(first), target(second)
  writeFile(t, filepath.Join(shared, "second.js"), "export {};\n")
  check("second script created", 1, 1)
  if target(first) != a || !target(second).ok || !b.stale || b.readers != 0 {
    t.Fatal("creating the second script must replace only its own answer")
  }
  check("quiet", 0, 1)
  writeFile(t, filepath.Join(shared, "first.js"), "export {};\n")
  check("first script created", 1, 2)
  if !target(first).ok || !a.stale || a.readers != 0 {
    t.Fatal("the confirmed import did not follow its own script")
  }
}
