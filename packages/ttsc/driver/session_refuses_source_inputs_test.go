package driver

import (
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestSessionRefusesSourceInputs verifies that editing an inherited config
// under its TypeScript name requires a new project (#3450).
//
//  1. Load two identical TypeScript sources and extend a JSON config.
//  2. Link the config to one source or that source to the config.
//  3. Check both files alongside a source read as a nested response file.
//
// @evidence contracts/testing.md#behavioral-verification A loaded Session answers both queries before an update.
// @evidence contracts/testing.md#independent-expectations The authored link alone gives a source the identity of the inherited config.
// @evidence contracts/testing.md#distinguishing-cases Both link directions must decline reuse. A separate file with the same text stays editable.
// @evidence contracts/testing.md#execution-ownership The memory project provides its own links and closes its Session.
func TestSessionRefusesSourceInputs(t *testing.T) {
  for _, reverse := range []bool{false, true} {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"extends":"./base.json","compilerOptions":{"noEmit":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
    base := write("base.json", "{}")
    data := write("src/data.ts", "{}")
    copyName := write("src/copy.ts", "{}")
    write("outer.args", "@src/args.ts")
    response := write("src/args.ts", " ")
    link, target := base, data
    if reverse {
      link, target = data, base
    }
    overlay := NewOverlayFS(compilerFS(aliasedDisk{memoryDisk(root), map[shimtspath.RootedPath]shimtspath.RootedPath{
      shimtspath.RootedPath(link): shimtspath.RootedPath(target),
    }}))
    program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: overlay, LinkedPlugins: &[]PluginEntry{}, TsgoArgs: []string{"@outer.args"}})
    if err != nil || program == nil || len(diagnostics) != 0 {
      t.Fatalf("load: %v %v", diagnostics, err)
    }
    session := NewSessionFromProgram(root, overlay, program)
    defer session.Close()
    if !session.Accepts(copyName) || !session.Contains(data) {
      t.Fatal("expected a member and an editable copy")
    }
    if session.Accepts(data) {
      t.Errorf("session accepted a config alias %s", link)
    }
    if known, same := session.Membership([]string{data}); known || same {
      t.Errorf("config alias membership: known=%v same=%v", known, same)
    }
    if !session.Contains(response) || session.Accepts(response) {
      t.Error("nested response source was not protected")
    }
  }
}
