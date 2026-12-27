package compiler_test

import (
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationTracksConfigManifests verifies that an imported
// manifest can select another base config without a source import of the
// package itself (#3370).
//
//  1. Extend a package whose manifest points at an imported JSON source.
//  2. Rebuild only the graph and check that the link still requires a reload.
//  3. Change the inherited null checks and restore them. Compare both
//     results with fresh tsc.
//
// @evidence contracts/testing.md#behavioral-verification Holds and Compile share the same resident host through graph and config changes.
// @evidence contracts/testing.md#independent-expectations Only strict null checking rejects null as a number. The upstream command independently checks every diagnostic.
// @evidence contracts/testing.md#distinguishing-cases An equal copy stays eligible. The manifest alias forces a reload even after the source graph was replaced.
// @evidence contracts/testing.md#execution-ownership The Go unit uses in-memory links and executes both compiler entry points in process.
func TestResidentCompilationTracksConfigManifests(t *testing.T) {
  const manifest = "/project/node_modules/preset/package.json"
  const data = "/project/src/settings.json"
  const other = "/project/src/copy.json"
  const main = "/project/src/main.ts"
  const loose = `{"tsconfig":"./loose.json"}`
  const strict = `{"tsconfig":"./strict.json"}`
  const reader = `import "./settings.json"; import "./copy.json"; export const n: number = null;`
  project := newResidentProject(t, []string{"--noEmit"})
  project.disk.links = map[string]string{manifest: data}
  project.disk.write("/project/tsconfig.json", `{"extends":"preset","compilerOptions":{"noLib":true,"module":"esnext","moduleResolution":"bundler","types":[],"resolveJsonModule":true},"files":["src/library.d.ts","src/main.ts"]}`)
  project.disk.write("/project/node_modules/preset/loose.json", `{"compilerOptions":{"strictNullChecks":false}}`)
  project.disk.write("/project/node_modules/preset/strict.json", `{"compilerOptions":{"strictNullChecks":true}}`)
  project.disk.write(data, loose)
  project.disk.write(other, loose)
  project.disk.write(main, reader)
  project.disk.write("/project/src/second.ts", "export {};")
  if result := project.compile("initial", ResidentChange{}); result.Status != 0 || !slices.Contains(result.ProgramFiles, data) {
    t.Fatalf("initial selection: %+v", result)
  }
  if member, same := project.host.Holds(other); !member || !same {
    t.Fatal("independent copy was refused")
  }
  if member, same := project.host.Holds(data); member || same {
    t.Error("compiler accepted an extends manifest alias")
  }
  project.disk.write(main, reader+` import "./second";`)
  if result := project.compile("new import", ResidentChange{Complete: true, Paths: []string{main}}); !result.Loaded || result.Status != 0 {
    t.Fatalf("missing graph rebuild: %+v", result)
  }
  if member, same := project.host.Holds(data); member || same {
    t.Error("rebuilding the graph lost the config's manifest")
  }
  change := ResidentChange{Complete: true, Paths: []string{data}}
  project.disk.write(data, strict)
  if result := project.compile("strict", change); !result.Loaded || !strings.Contains(result.Output, "TS2322") {
    t.Errorf("ignored strict base: %+v", result)
  }
  project.disk.write(data, loose)
  if result := project.compile("loose", change); !result.Loaded || result.Status != 0 {
    t.Errorf("retained strict base: %+v", result)
  }
}
