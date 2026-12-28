//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "testing"
)

// TestWorkspaceInstallMapsCopiesToAuthoredFiles verifies the file an installed
// copy stands for, which pnpm's installation map decides.
//
// A map this version cannot read, or one that contradicts itself, proves
// nothing, so the copy keeps the lint scope it had.
//
//  1. Author two packages and one map per row.
//  2. Ask for a copy. Require its authored file, a copy the map knows as
//     external, or no answer.
//
// @evidence contracts/testing.md#behavioral-verification The lookup reads a real installation map and real authored files.
// @evidence contracts/testing.md#independent-expectations The authored map names the origin of each copy.
// @evidence contracts/testing.md#distinguishing-cases A known layout, another layout, one copy with two origins, an origin without the file, an unlisted copy and a store outside the installation each give another answer.
// @evidence contracts/testing.md#execution-ownership The lookup runs in process over one temporary directory per row.
func TestWorkspaceInstallMapsCopiesToAuthoredFiles(t *testing.T) {
  runBesideOthers(t)
  const inside = "node_modules/.pnpm/api/node_modules/api"
  for _, row := range []struct {
    name, modules, asked, authored string
    known                          bool
  }{
    {name: "one origin", modules: "layoutVersion: 5\ninjectedDeps:\n  packages/api: [" + inside + "]\n", asked: inside + "/src/index.ts", authored: "packages/api/src/index.ts", known: true},
    {name: "one origin twice", modules: "layoutVersion: 5\ninjectedDeps:\n  packages/api: [" + inside + "]\n  ./packages/api: [" + inside + "]\n", asked: inside + "/src/index.ts", authored: "packages/api/src/index.ts", known: true},
    {name: "two origins", modules: "layoutVersion: 5\ninjectedDeps:\n  packages/api: [" + inside + "]\n  packages/web: [" + inside + "]\n", asked: inside + "/src/index.ts"},
    {name: "another layout", modules: "layoutVersion: 6\ninjectedDeps:\n  packages/api: [" + inside + "]\n", asked: inside + "/src/index.ts"},
    {name: "no map", modules: "layoutVersion: [\n", asked: inside + "/src/index.ts"},
    {name: "an origin without the file", modules: "layoutVersion: 5\ninjectedDeps:\n  packages/api: [" + inside + "]\n", asked: inside + "/src/gone.ts"},
    {name: "an unlisted copy", modules: "layoutVersion: 5\n", asked: inside + "/src/index.ts", known: true},
    {name: "a store outside", modules: "layoutVersion: 5\nvirtualStoreDir: ../store\ninjectedDeps:\n  packages/api: [store/api]\n", asked: "store/api/src/index.ts", authored: "packages/api/src/index.ts", known: true},
    {name: "an unlisted copy outside", modules: "layoutVersion: 5\nvirtualStoreDir: ../store\n", asked: "store/api/src/index.ts", known: true},
    {name: "a file outside the store", modules: "layoutVersion: 5\nvirtualStoreDir: ../store\n", asked: "stored/api/src/index.ts"},
  } {
    root := realProjectPath(t.TempDir())
    writeFile(t, filepath.Join(root, "packages", "api", "src", "index.ts"), "export {};\n")
    writeFile(t, filepath.Join(root, "packages", "web", "src", "index.ts"), "export {};\n")
    writeFile(t, filepath.Join(root, "node_modules", ".modules.yaml"), row.modules)
    projects := &workspaceProjects{
      root:           root,
      configDir:      filepath.Join(root, "app"),
      inputs:         newConsultedWorkspaceInputs(nil),
      pnpmMembership: &pnpmMembership{},
      modules:        map[string]*workspaceModules{},
    }
    want := ""
    if row.authored != "" {
      want = filepath.Join(root, filepath.FromSlash(row.authored))
    }
    authored, known := projects.installedSource(filepath.Join(root, filepath.FromSlash(row.asked)))
    if authored != want || known != row.known {
      t.Errorf("%s: %q known=%t, want %q known=%t", row.name, authored, known, want, row.known)
    }
  }
}
