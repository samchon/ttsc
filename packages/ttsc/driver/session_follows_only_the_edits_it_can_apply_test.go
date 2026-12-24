package driver

import (
  "os"
  "path/filepath"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// aliasedDisk is a memoryFS on which some names are links to others.
type aliasedDisk struct {
  *memoryFS
  aliases map[shimtspath.RootedPath]shimtspath.RootedPath
}

func (d aliasedDisk) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  if target, linked := d.aliases[path]; linked {
    return target
  }
  return path
}

// TestSessionFollowsOnlyTheEditsItCanApply verifies which edits a resident
// Program takes in place. An edit it wrongly takes leaves options, roots or
// resolution stale without an error.
//
//  1. Import every kind of JSON file into one project: data, its manifest, its
//     config, an extended config, a referenced project's config and a link to the
//     extended one. Require only source and data to be accepted.
//  2. Advance a project on disk while one condition of the update fails at a
//     time, and require a refusal that leaves the Program alone.
//  3. Advance it under two names of one file, and require one read and the new
//     text.
//
// @evidence contracts/testing.md#behavioral-verification Session.Accepts and Session.AdvanceContent run on loaded Programs, and the text is read back from the Program.
// @evidence contracts/testing.md#independent-expectations The authored extends, references and link name the configs; the text on disk is the authored one.
// @evidence contracts/testing.md#distinguishing-cases JSON files differ only in the role the project gives them, and each refusal differs from the final accepted edit in one condition.
// @evidence contracts/testing.md#execution-ownership In-package Go unit. The first project is in memory; AdvanceContent reads the real disk, so the second has two small files there.
func TestSessionFollowsOnlyTheEditsItCanApply(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"extends":"./base.json","compilerOptions":{"noEmit":true,"module":"esnext","moduleResolution":"bundler","resolveJsonModule":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"],"references":[{"path":"./lib"}]}`)
  base := write("base.json", `{"compilerOptions":{"strict":true}}`)
  alias := write("alias.json", `{"compilerOptions":{"strict":true}}`)
  write("lib/tsconfig.json", `{"compilerOptions":{"composite":true,"types":[],"lib":["es5"]},"files":["lib.ts"]}`)
  write("lib/lib.ts", "export {};\n")
  write("package.json", `{"name":"accepts"}`)
  write("data.json", `{"value":1}`)
  write("src/index.ts", `import "../tsconfig.json";
import "../base.json";
import "../alias.json";
import "../lib/tsconfig.json";
import "../package.json";
import "../data.json";
`)
  overlay := NewOverlayFS(compilerFS(aliasedDisk{memoryDisk(root), map[shimtspath.RootedPath]shimtspath.RootedPath{
    shimtspath.RootedPath(alias): shimtspath.RootedPath(base),
  }}))
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: overlay, LinkedPlugins: &[]PluginEntry{}})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()
  session := NewSessionFromProgram(root, overlay, program)
  for name, accepted := range map[string]bool{
    "src/index.ts":      true,
    "data.json":         true,
    "package.json":      false,
    "tsconfig.json":     false,
    "base.json":         false,
    "alias.json":        false,
    "lib/tsconfig.json": false,
  } {
    if session.sourceFile(root+"/"+name) == nil {
      t.Errorf("%s is no member of the Program", name)
    }
    if got := session.Accepts(root + "/" + name); got != accepted {
      t.Errorf("an edit of %s is accepted: %t, want %t", name, got, accepted)
    }
  }
  if session.Accepts(root + "/lib/lib.ts") {
    t.Error("a file outside the Program is accepted")
  }

  folder := t.TempDir()
  save := residentFixtureWriter(t, folder)
  save("tsconfig.json", memoryConfig)
  one, lost := save("src/one.ts", "export const one = 1;\n"), save("src/lost.ts", "export {};\n")
  resident := openResidentSession(t, folder, LoadProgramOptions{LinkedPlugins: &[]PluginEntry{}})
  advancing := resident.Program()
  defer advancing.Close()
  const text = "export const one = 2;\n"
  save("src/one.ts", text)
  if err := os.Remove(lost); err != nil {
    t.Fatal(err)
  }
  nothing := func() func() { return func() {} }
  before := advancing.TSProgram
  for _, refusal := range []struct {
    name, path, document string
    // arrange breaks one condition and returns what restores it.
    arrange func() func()
  }{
    {"a relative path", "src/one.ts", "", nothing},
    {"no member", filepath.Join(folder, "src", "absent.ts"), "", nothing},
    {"an unreadable member", lost, "", nothing},
    {"a snapshot the Program was not loaded from", one, "snapshot.json", nothing},
    {"a missing snapshot", one, "", func() func() {
      disk := advancing.inputObserver.FS
      advancing.inputObserver.FS = &compilationSnapshotFS{FS: disk}
      return func() { advancing.inputObserver.FS = disk }
    }},
    {"a mapped project", one, "", func() func() {
      advancing.mapped = true
      return func() { advancing.mapped = false }
    }},
    {"trees a plugin may have changed", one, "", func() func() {
      entries := advancing.plugins.entries
      advancing.plugins.entries = []PluginEntry{{Name: "changing", Stage: "transform", Plugin: planProgramHook{}}}
      return func() { advancing.plugins.entries = entries }
    }},
    {"a projection that declared one file", one, "", func() func() {
      declarations := advancing.plugins.declarations
      advancing.plugins.declarations = newPluginFileDeclarations()
      advancing.plugins.declarations.forPlugin(0).addComplete("src/one.ts")
      advancing.sourceTransforms = []sourceTransformSlot{{index: 0}}
      return func() { advancing.plugins.declarations, advancing.sourceTransforms = declarations, nil }
    }},
  } {
    restore := refusal.arrange()
    moved, _, _, reads, ok := resident.AdvanceContent([]string{refusal.path}, refusal.document)
    restore()
    if ok || len(moved) != 0 || reads != 0 || advancing.TSProgram != before {
      t.Fatalf("%s: moved %v with %d reads, accepted %t", refusal.name, moved, reads, ok)
    }
  }
  moved, _, loads, reads, ok := resident.AdvanceContent([]string{one, folder + "/src/../src/one.ts"}, "")
  if !ok || len(moved) != 1 || loads != 0 || reads != 1 {
    t.Fatalf("two names of one file moved %v with %d loads and %d reads, accepted %t", moved, loads, reads, ok)
  }
  if file := resident.sourceFile(one); file == nil || file.Text() != text || string(file.FileName()) != moved[0] {
    t.Errorf("the Program holds %v after the edit of %v", file, moved)
  }
}
