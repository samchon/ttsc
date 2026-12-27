package linthost

import (
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
)

type configAliasDisk struct {
  memoryProjectFS
  alias, target tspath.RootedPath
}

func (d configAliasDisk) Realpath(path tspath.RootedPath) tspath.RootedPath {
  if path == d.alias {
    return d.target
  }
  return path
}

// TestChangedSourcesRespectReferencedConfigs verifies that a JSON import
// cannot conceal a change to a referenced project's options (#3159).
//
//  1. Import the referenced config, its base, a link to the base and data.
//  2. Change the data beside each config edit and require the whole batch
//     to be refused before the data can replace its original tree.
//  3. Restore the config texts and require the data edit alone to advance.
//
// @evidence contracts/testing.md#behavioral-verification The lint Program loads real project references and decides whether to apply each batch to its resident generation.
// @evidence contracts/testing.md#independent-expectations References and extends name the two inputs. The memory disk gives the third spelling the base's identity.
// @evidence contracts/testing.md#distinguishing-cases The same sources with equal text permit an update. A changed data module does not decide compiler options.
// @evidence contracts/testing.md#execution-ownership The test owns the in-memory project, the alias and the resident Program. No process or system link is needed.
func TestChangedSourcesRespectReferencedConfigs(t *testing.T) {
  root := memoryProjectRoot(t)
  const base = `{"compilerOptions":{"strict":false}}`
  const ref = `{"extends":"./base.json","compilerOptions":{"composite":true,"types":[]},"files":["index.ts"]}`
  files := map[string]string{
    "tsconfig.json":     `{"compilerOptions":{"noLib":true,"module":"esnext","moduleResolution":"bundler","resolveJsonModule":true,"types":[]},"files":["index.ts"],"references":[{"path":"./lib"}]}`,
    "index.ts":          `import "./lib/tsconfig.json"; import "./lib/base.json"; import "./alias.json"; import "./data.json";`,
    "lib/tsconfig.json": ref,
    "lib/base.json":     base,
    "lib/index.ts":      "export {};",
    "alias.json":        base,
    "data.json":         `{"value":0}`,
  }
  p, diagnostics, err := loadMemoryProgram(t, root, files, loadProgramOptions{forceNoEmit: true})
  if err != nil || p == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %+v", err, diagnostics)
  }
  t.Cleanup(p.close)
  path := func(name string) string { return filepath.ToSlash(filepath.Join(root, name)) }
  disk := configAliasDisk{p.sourceDisk().(memoryProjectFS), tspath.RootedPath(path("alias.json")), tspath.RootedPath(path("lib/base.json"))}
  p.sourceFS = disk
  const edited = `{"value":1}`
  data := path("data.json")
  disk.Set(data, edited)
  original := p.tsProgram
  for _, name := range []string{"lib/tsconfig.json", "lib/base.json", "alias.json"} {
    if p.sourceFileByPath(path(name)) == nil {
      t.Fatalf("missing JSON member %s", name)
    }
    if name == "lib/tsconfig.json" {
      disk.Set(path(name), `{"compilerOptions":{"composite":true,"strict":true},"files":["index.ts"]}`)
    } else {
      disk.Set(string(disk.alias), `{"compilerOptions":{"strict":true}}`)
      disk.Set(string(disk.target), `{"compilerOptions":{"strict":true}}`)
    }
    updates, loads, ok := p.applyChangedSources([]string{data, path(name)}, nil)
    if ok || updates != 0 || loads != 0 || p.tsProgram != original {
      t.Fatalf("admitted config edit %s with updates=%d loads=%d", name, updates, loads)
    }
    disk.Set(path("lib/tsconfig.json"), ref)
    disk.Set(string(disk.alias), base)
    disk.Set(string(disk.target), base)
  }
  paths := []string{data, path("lib/tsconfig.json"), path("lib/base.json"), path("alias.json")}
  if updates, loads, ok := p.applyChangedSources(paths, nil); !ok || updates != len(paths) || loads != 0 {
    t.Fatalf("data edit updates=%d loads=%d accepted=%t", updates, loads, ok)
  }
  if file := p.sourceFileByPath(data); file == nil || file.Text() != edited {
    t.Error("data edit did not reach the Program")
  }
}
