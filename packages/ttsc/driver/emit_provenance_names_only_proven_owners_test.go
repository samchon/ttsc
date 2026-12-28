package driver

import (
  "errors"
  "maps"
  "os"
  "path/filepath"
  "reflect"
  "slices"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestEmitProvenanceNamesOnlyProvenOwners verifies which outputs a build
// records and which source files it names as theirs.
//
// A runtime watches the named sources for each output it loads. One named
// without proof is watched for another text than was compiled, and an output
// listed though it was not written hides a stale one.
//
//  1. Record the outputs of a project in which two sources share one output, some
//     sources have no valid observation, one write fails and one is skipped.
//  2. Require every written output with its sorted owners, and none where an
//     owner is unproven, unknown or unobserved.
//  3. Publish the record: a relative path and an absent record are refused, and
//     an older record that has a second name keeps its text under it. One that
//     cannot be published fails and leaves nothing behind.
//
// @evidence contracts/testing.md#behavioral-verification The production recorder wraps an authored writer over a real Program, and its record is published to disk and read back.
// @evidence contracts/testing.md#independent-expectations The project's rootDir and outDir decide each output's sources; the test itself fails, skips or unproves the others.
// @evidence contracts/testing.md#distinguishing-cases One, two, unproven, unobserved and unknown owners, a failed and a skipped write, a script beside a declaration, and an absent observer each differ from the plain output in one fact.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a project in memory. It emits nothing and writes one record to its own folder.
func TestEmitProvenanceNamesOnlyProvenOwners(t *testing.T) {
  t.Parallel()
  if _, _, err := (*Program)(nil).NewEmitProvenanceRecorder(nil); err == nil {
    t.Error("no Program was given a recorder")
  }
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"jsx":"react","rootDir":"src","outDir":"dist","types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["src/one.ts","src/shared.tsx","src/shared.ts","src/changed.ts","src/lost.ts","src/half.ts","src/half.tsx","src/failed.ts","src/skipped.ts"]}`)
  for _, name := range []string{"one.ts", "shared.tsx", "shared.ts", "changed.ts", "lost.ts", "half.ts", "half.tsx", "failed.ts", "skipped.ts"} {
    write("src/"+name, "export {};\n")
  }
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: residentDisk(root), LinkedPlugins: &[]PluginEntry{}})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()
  native := func(name string) string { return filepath.FromSlash(root + "/" + name) }
  // The compiler reads one source again with another text, and two sources are
  // left out of what its ledger holds.
  loaded, replay := program.inputObserver, inputledger.New(residentDisk(root))
  write("src/changed.ts", "export const changed = 1;\n")
  replay.ReadFile(shimtspath.RootedFilePathFromAbsolute(root + "/src/changed.ts"))
  loaded.Merge(replay)
  observer := inputledger.New(loaded.FS)
  observer.Adopt(slices.DeleteFunc(loaded.Paths(), func(path string) bool {
    return path == native("src/lost.ts") || path == native("src/half.tsx")
  }), loaded)
  program.inputObserver = observer

  refused := errors.New("refused")
  record := func() map[string][]string {
    t.Helper()
    recorded, snapshot, err := program.NewEmitProvenanceRecorder(func(name shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
      if filepath.Base(string(name)) == "failed.js" {
        return refused
      }
      return nil
    })
    if err != nil {
      t.Fatal(err)
    }
    for _, name := range []string{"one.js", "one.d.ts", "one.js.map", "shared.js", "changed.js", "lost.js", "half.js", "failed.js", "skipped.js", "stranger.js", "stranger.mjs", "stranger.cjs", "stranger.jsx"} {
      data := &shimcompiler.WriteFileData{SkippedDtsWrite: name == "skipped.js"}
      if err := recorded(shimtspath.RootedFilePathFromAbsolute(root+"/dist/"+name), "", data); (err != nil) != (name == "failed.js") {
        t.Errorf("writing %s answered %v", name, err)
      }
    }
    return snapshot()
  }
  want := map[string][]string{
    native("dist/one.js"):       {native("src/one.ts")},
    native("dist/shared.js"):    {native("src/shared.ts"), native("src/shared.tsx")},
    native("dist/changed.js"):   {},
    native("dist/lost.js"):      {},
    native("dist/half.js"):      {},
    native("dist/stranger.js"):  {},
    native("dist/stranger.mjs"): {},
    native("dist/stranger.cjs"): {},
    native("dist/stranger.jsx"): {},
  }
  got := record()
  if !reflect.DeepEqual(got, want) {
    t.Errorf("recorded %v, want %v", got, want)
  }
  program.inputObserver = nil
  for output, owners := range record() {
    if owners == nil || len(owners) != 0 {
      t.Errorf("%s has the owners %v without an observer", output, owners)
    }
  }
  program.inputObserver = observer

  folder := t.TempDir()
  file, kept := filepath.Join(folder, "record.json"), filepath.Join(folder, "kept.json")
  if err := os.WriteFile(kept, []byte("old"), 0o600); err != nil {
    t.Fatal(err)
  }
  if err := os.Link(kept, file); err != nil {
    t.Fatal(err)
  }
  if err := WriteEmitProvenanceJSON("record.json", want); err == nil {
    t.Error("a relative path was accepted")
  }
  if err := WriteEmitProvenanceJSON(file, nil); err == nil {
    t.Error("an absent record was accepted")
  }
  if err := WriteEmitProvenanceJSON(file, map[string][]string{"/out.js": {"/in.ts"}, "/unknown.js": {}}); err != nil {
    t.Fatal(err)
  }
  contents := map[string]string{}
  entries, err := os.ReadDir(folder)
  if err != nil {
    t.Fatal(err)
  }
  for _, entry := range entries {
    text, err := os.ReadFile(filepath.Join(folder, entry.Name()))
    if err != nil {
      t.Fatal(err)
    }
    contents[entry.Name()] = string(text)
  }
  if want := map[string]string{"kept.json": "old", "record.json": `{"/out.js":["/in.ts"],"/unknown.js":[]}`}; !maps.Equal(contents, want) {
    t.Errorf("the folder holds %q, want %q", contents, want)
  }

  // A folder at the record's place cannot be replaced by it.
  taken := t.TempDir()
  if err := os.MkdirAll(filepath.Join(taken, "record.json", "inner"), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := WriteEmitProvenanceJSON(filepath.Join(taken, "record.json"), want); err == nil {
    t.Error("a record that was not published was reported as written")
  }
  if left, err := os.ReadDir(taken); err != nil || len(left) != 1 {
    t.Errorf("an unpublished record left %v, %v", left, err)
  }
}
