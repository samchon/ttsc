package compiler

import (
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

// unreadableFS lists files whose texts it cannot give.
type unreadableFS struct {
  vfs.FS
  names []tspath.RootedFilePath
}

func (d unreadableFS) ReadFile(name tspath.RootedFilePath) (string, bool) {
  if slices.Contains(d.names, name) {
    return "", false
  }
  return d.FS.ReadFile(name)
}

// TestBoundReferencesMaskTargetsTheProgramLacks verifies what a file's names
// are bound to when the compiler found a target and could not load it.
//
// The resolution still names the target. A comparison that trusts it takes the
// file for unchanged once the target can be read, and keeps its old errors.
//
//  1. Load files that name a held and a lost target, by an import, by a type
//     directive and by both.
//  2. Require the held targets, and whether one is lost.
//  3. Require a view that agrees with the resolutions on the held names alone,
//     and none where nothing is lost.
//
// @evidence contracts/testing.md#behavioral-verification BoundReferences runs over a Program that the compiler loaded from a disk that refuses two texts.
// @evidence contracts/testing.md#independent-expectations The refused files state which names lose their target.
// @evidence contracts/testing.md#distinguishing-cases Held stands beside lost for each form, and each form is lost alone and together with the other.
// @evidence contracts/testing.md#execution-ownership Go unit over the compiler's map filesystem; it writes nothing and starts no process.
func TestBoundReferencesMaskTargetsTheProgramLacks(t *testing.T) {
  const heldModule, lostModule = "import \"./held\";\n", "import \"./lost\";\n"
  const heldTypes, lostTypes = "/// <reference types=\"held\" />\n", "/// <reference types=\"lost\" />\n"
  const module, types = "/project/held.ts", "/project/node_modules/held/index.d.ts"
  rows := []struct {
    name, text string
    held       []tspath.PathKey
    lost       bool
    // How many modules and directives the view leaves unresolved.
    modules, directives int
  }{
    {name: "held", text: heldTypes + heldModule, held: []tspath.PathKey{module, types}},
    {name: "module", text: heldTypes + heldModule + lostModule, held: []tspath.PathKey{module, types}, lost: true, modules: 1},
    {name: "directive", text: heldTypes + lostTypes + heldModule, held: []tspath.PathKey{module, types}, lost: true, directives: 1},
    {name: "directive_alone", text: lostTypes, lost: true, directives: 1},
    {name: "both", text: lostTypes + lostModule, lost: true, modules: 1, directives: 1},
  }
  files := map[string]any{
    "/project/tsconfig.json":                  `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler"},"include":["row_*.ts"]}`,
    "/project/held.ts":                        "export {};\n",
    "/project/lost.ts":                        "export {};\n",
    "/project/node_modules/held/index.d.ts":   "declare const held: number;\n",
    "/project/node_modules/lost/index.d.ts":   "declare const lost: number;\n",
    "/project/node_modules/held/package.json": `{"name":"held"}`,
    "/project/node_modules/lost/package.json": `{"name":"lost"}`,
  }
  for _, row := range rows {
    files["/project/row_"+row.name+".ts"] = row.text + "export {};\n"
  }
  disk := unreadableFS{vfstest.FromMap(files, tspath.CaseSensitive), []tspath.RootedFilePath{"/project/lost.ts", "/project/node_modules/lost/index.d.ts"}}
  program := loadMemoryProgram(t, disk, "/project/tsconfig.json", false)
  resolutions := ResolutionsOf(program)
  for _, row := range rows {
    file := program.GetSourceFile(tspath.RootedFilePath("/project/row_" + row.name + ".ts"))
    references, missing, view := resolutions.BoundReferences(program, file)
    var held []tspath.PathKey
    for _, reference := range references {
      held = append(held, reference.PathKey())
    }
    slices.Sort(held)
    if !slices.Equal(held, row.held) || missing != row.lost || (view != nil) != row.lost {
      t.Errorf("%s: bound to %v (missing %v, view %v), want %v (missing %v)", row.name, held, missing, view != nil, row.held, row.lost)
      continue
    }
    if view == nil {
      continue
    }
    path := file.PathKey()
    if view.SameBindings(resolutions, path) || len(view.modules[path]) != len(resolutions.modules[path]) || len(view.typeReferences[path]) != len(resolutions.typeReferences[path]) {
      t.Errorf("%s: the view states no lost name or drops one: %+v", row.name, view)
    }
    modules, directives := 0, 0
    for _, resolved := range view.modules[path] {
      if resolvedModuleName(resolved) == "" {
        modules++
      }
    }
    for _, resolved := range view.typeReferences[path] {
      if resolvedTypeReferenceName(resolved) == "" {
        directives++
      }
    }
    if modules != row.modules || directives != row.directives {
      t.Errorf("%s: %d modules and %d directives are masked, want %d and %d", row.name, modules, directives, row.modules, row.directives)
    }
  }
}
