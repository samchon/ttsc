package main

import (
  "crypto/sha256"
  "errors"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeGraphIndexesHaveOneOrderAndOwner verifies the rows an edit and an
// unchanged request are judged by do not depend on who found them.
//
//  1. Project two configs with roots out of order and one root twice.
//  2. Release an external declaration nobody refers to, and offer a new one that
//     nobody refers to either.
//  3. Ask who depends on a file that imports itself, and select for a dependent
//     the Program does not hold. No partial graph can be made then.
//  4. Hash a folder with a file, a folder, a link to a folder and a link to
//     nothing. Only what the compiler sees counts.
//  5. Ask for the place of a path that is gone, and for the identity of an
//     executable nobody can name.
//
// @evidence contracts/testing.md#behavioral-verification The real operations of one projection run over authored rows, a loaded Program and a real folder.
// @evidence contracts/testing.md#independent-expectations The order, the released id and the visible names are written out. The hash is computed from those names with the standard library.
// @evidence contracts/testing.md#distinguishing-cases Two configs share a root name, so an order by file alone differs. The unreferenced new declaration must not be sent, and the held one must go.
// @evidence contracts/testing.md#execution-ownership In-process values, one temporary project and no Git command.
func TestServeGraphIndexesHaveOneOrderAndOwner(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs" },
  "include": ["src"]
}`)
  writeGraphFile(t, filepath.Join(root, "src", "self.ts"), "import * as self from \"./self\";\nexport const own = 1;\nvoid self;\n")
  physical := filepath.ToSlash(root)
  at := func(config, file string) graph.RootFile {
    return graph.RootFile{Config: physical + "/" + config, File: physical + "/" + file}
  }
  normalized, _, err := normalizeServeGraphProvenance(graph.NewWirePaths(physical), graph.Provenance{Universe: graph.Universe{
    Roots: []graph.RootFile{at("b.json", "a.ts"), at("a.json", "b.ts"), at("a.json", "a.ts"), at("a.json", "b.ts")},
  }})
  if want := []graph.RootFile{{Config: "a.json", File: "a.ts"}, {Config: "a.json", File: "b.ts"}, {Config: "b.json", File: "a.ts"}}; err != nil || !slices.Equal(normalized.Universe.Roots, want) {
    t.Errorf("roots = %v (%v), want %v", normalized.Universe.Roots, err, want)
  }

  prior := &serveGraphStore{
    references:    map[string]int{"held": 1, "kept": 1},
    externalNodes: map[string]graph.DumpNode{"held": {ID: "held"}, "kept": {ID: "kept"}},
  }
  moved := movedServeGraphExternals(prior, map[string]graph.DumpNode{"unused": {ID: "unused"}, "used": {ID: "used"}, "kept": {ID: "kept"}}, map[string]int{"held": -1, "used": 1})
  if _, released := moved["held"]; len(moved) != 2 || !released || moved["held"] != nil || moved["used"] == nil {
    t.Errorf("moved external declarations: %v", moved)
  }

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  program := session.compiler.Program()
  if reverse := reverseGraphDependencies(program); len(reverse) != 0 {
    t.Errorf("a file that imports itself has the dependents %v", reverse)
  }
  self := ""
  for file := range authoredGraphFiles(program) {
    self = file
  }
  if selected := invalidatedGraphFiles(program, nil, []string{self}, []string{self}); len(selected) != 1 || !selected[self] {
    t.Errorf("an edit of the only file selects %v", selected)
  }
  if selected := invalidatedGraphFiles(program, map[string][]string{self: {physical + "/gone.ts"}}, []string{self}, []string{self}); selected != nil {
    t.Errorf("a dependent the Program lacks left the selection %v", selected)
  }

  folder := filepath.Join(root, "listed")
  writeGraphFile(t, filepath.Join(folder, "file.ts"), "")
  if err := os.Mkdir(filepath.Join(folder, "inner"), 0o755); err != nil {
    t.Fatal(err)
  }
  gone := filepath.Join(root, "gone")
  if err := os.Mkdir(gone, 0o755); err != nil {
    t.Fatal(err)
  }
  createAuxiliaryDirectoryLink(t, filepath.Join(root, "src"), filepath.Join(folder, "linked"))
  createAuxiliaryDirectoryLink(t, gone, filepath.Join(folder, "nowhere"))
  if err := os.Remove(gone); err != nil {
    t.Fatal(err)
  }
  if accessibleDirectoryEntriesHash(folder) != sha256.Sum256([]byte(`[["file.ts"],["inner","linked"],["linked"]]`)) {
    t.Error("the hash of the folder is not the one of its file, its two folders, and its directory link")
  }

  if place := diskRealpath(gone); place != "" {
    t.Errorf("a path that is gone has the place %s", place)
  }
  if identity := executableIdentity("", errors.New("unknown")); identity != "" {
    t.Errorf("an executable nobody can name is %q", identity)
  }
  if !strings.HasSuffix(self, "/src/self.ts") {
    t.Errorf("the project's file is %q", self)
  }
}
