package driver

import (
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestSessionTracksConfigManifests verifies that a JSON edit cannot
// bypass the choice of base config through a package link (#3370).
//
//  1. Load a package-selected base and import the package manifest by
//     its physical name alongside a separate copy.
//  2. Ask which JSON edits the session can accept before and after a
//     source change rebuilds the Program with the same parsed config.
//
// @evidence contracts/testing.md#behavioral-verification Session.Accepts and Membership decide whether a resident edit can replace a full load.
// @evidence contracts/testing.md#independent-expectations Only the linked name supplies the package's tsconfig field. The authored copy shares its text alone.
// @evidence contracts/testing.md#distinguishing-cases The package supplies no module imports. Changing another file's imports cannot retire reads of the parsed config.
// @evidence contracts/testing.md#execution-ownership The Go unit constructs a memory disk with a physical alias and closes the loaded session.
func TestSessionTracksConfigManifests(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"extends":"preset","compilerOptions":{"noEmit":true,"module":"esnext","moduleResolution":"bundler","resolveJsonModule":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["src/main.ts"]}`)
  write("node_modules/preset/base.json", `{"compilerOptions":{"strictNullChecks":true}}`)
  const content = `{"tsconfig":"./base.json"}`
  manifest := write("node_modules/preset/package.json", content)
  settings := write("src/settings.json", content)
  duplicate := write("src/other.json", content)
  const code = `import "./settings.json"; import "./other.json";`
  main := write("src/main.ts", code)
  write("src/extra.ts", "export {};")
  overlay := NewOverlayFS(compilerFS(aliasedDisk{memoryDisk(root), map[shimtspath.RootedPath]shimtspath.RootedPath{
    shimtspath.RootedPath(manifest): shimtspath.RootedPath(settings),
  }}))
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: overlay, LinkedPlugins: &[]PluginEntry{}})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  session := NewSessionFromProgram(root, overlay, program)
  defer session.Close()
  if !program.ParsedConfig.CompilerOptions().StrictNullChecks.IsTrue() || !session.Contains(settings) {
    t.Fatal("expected the selected config and its imported manifest")
  }
  check := func() {
    t.Helper()
    if !session.Accepts(duplicate) {
      t.Fatal("independent copy was refused")
    }
    if session.Accepts(settings) {
      t.Error("session accepted an extends manifest alias")
    }
    if known, same := session.Membership([]string{settings}); known || same {
      t.Errorf("manifest membership: known=%v same=%v", known, same)
    }
  }
  check()
  if session.Apply(main, code+` import "./extra";`) {
    t.Fatal("a new import did not replace the graph")
  }
  check()
}
