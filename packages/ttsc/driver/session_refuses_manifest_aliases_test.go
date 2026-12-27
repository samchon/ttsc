package driver

import (
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestSessionRefusesManifestAliases verifies that a host reloads after a
// manifest change reported under its imported JSON name (#3331).
//
//  1. Import two copies of a manifest that resolves a package import.
//  2. Give one copy the manifest's identity under either link direction.
//  3. Ask for membership and edit admission under both imported names.
//
// @evidence contracts/testing.md#behavioral-verification A loaded Session answers the same membership and admission queries that precede a resident edit.
// @evidence contracts/testing.md#independent-expectations Only the authored link shares a physical file with the package import mapping.
// @evidence contracts/testing.md#distinguishing-cases A link to the manifest and a manifest pointing at the source both require reload. A separate equal file stays editable.
// @evidence contracts/testing.md#execution-ownership The Go unit owns its memory disk and closes the loaded session. No native link or process is required.
func TestSessionRefusesManifestAliases(t *testing.T) {
  for _, link := range []string{"package.json", "src/data.json"} {
    t.Run(link, func(t *testing.T) {
      root := newMemoryProject(t)
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", `{"compilerOptions":{"noEmit":true,"module":"esnext","moduleResolution":"bundler","resolveJsonModule":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
      const contents = `{"type":"module","imports":{"#left":"./src/value.ts"}}`
      manifest := write("package.json", contents)
      data := write("src/data.json", contents)
      copyName := write("src/copy.json", contents)
      write("src/value.ts", "export const value = 1;")
      write("src/index.ts", "import './data.json'; import './copy.json'; export { value } from '#left';")
      source, target := manifest, data
      if link == "src/data.json" {
        source, target = data, manifest
      }
      overlay := NewOverlayFS(compilerFS(aliasedDisk{memoryDisk(root), map[shimtspath.RootedPath]shimtspath.RootedPath{
        shimtspath.RootedPath(source): shimtspath.RootedPath(target),
      }}))
      program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: overlay, LinkedPlugins: &[]PluginEntry{}})
      if err != nil || program == nil || len(diagnostics) != 0 {
        t.Fatalf("load: %v %v", diagnostics, err)
      }
      session := NewSessionFromProgram(root, overlay, program)
      defer session.Close()
      if !session.Contains(data) || !session.Accepts(copyName) {
        t.Fatal("expected an imported alias and an editable independent copy")
      }
      if session.Accepts(copyName, data) {
        t.Error("session accepted a manifest alias")
      }
      if known, same := session.Membership([]string{data}); known || same {
        t.Errorf("manifest alias membership: known=%v same=%v", known, same)
      }
      if known, same := session.Membership([]string{copyName}); !known || !same {
        t.Errorf("independent JSON membership: known=%v same=%v", known, same)
      }
    })
  }
}
