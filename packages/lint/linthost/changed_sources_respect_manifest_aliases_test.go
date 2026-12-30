package linthost

import (
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestChangedSourcesRespectManifestAliases verifies that an imported JSON
// document cannot hide a change to package imports behind a link (#3331).
//
//  1. Resolve #left from package.json and import a second spelling of it.
//  2. Accept a report with unchanged text. Retarget #left and report only
//     the JSON source. Require a reload before replacing any tree.
//  3. Reverse the link and confirm that a fresh load selects the new target.
//
// @evidence contracts/testing.md#behavioral-verification The lint host resolves a package import and decides whether the resident Program can accept the reported source update.
// @evidence contracts/testing.md#independent-expectations The imports map names a.ts before the edit and b.ts afterwards. Both paths read the same physical file under the fixture's link mapping.
// @evidence contracts/testing.md#distinguishing-cases A manifest can link to ordinary data or an imported alias can link to the manifest. The unchanged report must reuse the Program in both cases.
// @evidence contracts/testing.md#execution-ownership The Go test owns the project and the two physical path mappings in memory. No system symlink or external host is required.
func TestChangedSourcesRespectManifestAliases(t *testing.T) {
  root := memoryProjectRoot(t)
  path := func(name string) string { return filepath.ToSlash(filepath.Join(root, name)) }
  const original = `{"type":"module","imports":{"#left":"./src/a.ts"}}`
  const edited = `{"type":"module","imports":{"#left":"./src/b.ts"}}`
  files := map[string]string{
    "tsconfig.json": `{"compilerOptions":{"noLib":true,"types":[],"module":"ESNext","moduleResolution":"Bundler","resolveJsonModule":true},"files":["src/main.ts"]}`,
    "package.json":  original,
    "src/data.json": original,
    "src/main.ts":   `import data from "./data.json"; import { value } from "#left"; export const n: number = value; export { data };`,
    "src/a.ts":      "export const value = 1;",
    "src/b.ts":      "export const value = 'b';",
  }
  data, manifest := path("src/data.json"), path("package.json")
  for _, link := range []struct{ description, alias, target string }{
    {"a package.json link to the imported document", manifest, data},
    {"an imported link to package.json", data, manifest},
  } {
    t.Run(link.description, func(t *testing.T) {
      p, diags, err := loadMemoryProgram(t, root, files, loadProgramOptions{forceNoEmit: true})
      if err != nil || p == nil || len(diags) != 0 {
        t.Fatalf("load: %v %+v", err, diags)
      }
      t.Cleanup(p.close)
      if p.sourceFileByPath(data) == nil || p.sourceFileByPath(path("src/a.ts")) == nil || p.sourceFileByPath(path("src/b.ts")) != nil {
        t.Fatal("expected the JSON source and only the initial #left target")
      }
      disk := configAliasDisk{p.sourceDisk().(memoryProjectFS), tspath.RootedPath(link.alias), tspath.RootedPath(link.target)}
      p.sourceFS = disk
      generation := p.tsProgram
      if _, _, ok := p.applyChangedSources([]string{data}, nil); !ok || p.tsProgram != generation {
        t.Fatal("unchanged content forced a reload")
      }
      disk.Set(data, edited)
      disk.Set(manifest, edited)
      updates, loads, ok := p.applyChangedSources([]string{data}, nil)
      if ok || updates != 0 || loads != 0 || p.tsProgram != generation {
        t.Errorf("allowed an in-place update: updates=%d loads=%d", updates, loads)
      }
    })
  }
  files["src/data.json"], files["package.json"] = edited, edited
  cold, diags, err := loadMemoryProgram(t, root, files, loadProgramOptions{forceNoEmit: true})
  if err != nil || cold == nil || len(diags) != 0 {
    t.Fatalf("reload: %v %+v", err, diags)
  }
  defer cold.close()
  if cold.sourceFileByPath(path("src/a.ts")) != nil || cold.sourceFileByPath(path("src/b.ts")) == nil {
    t.Fatal("the edited manifest must redirect #left to b.ts")
  }
}
