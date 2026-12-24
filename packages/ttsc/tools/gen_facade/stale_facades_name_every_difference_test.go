package main

import (
  "bytes"
  "go/ast"
  "go/build"
  "go/parser"
  "go/token"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strconv"
  "strings"
  "testing"
)

// TestCommittedFacadesExportWhatTheirBridgesDo verifies every committed facade
// exports exactly the names its bridge exports, each of the same kind, and
// requires exactly the bridges it imports.
//
// A name the bridge gained is missing from the plugin surface without any
// compile error. A removed one, or a forwarded signature that changed, stops the
// facade from compiling in every other Go unit, so names and kinds are what is
// left to compare, and those need no type check of the compiler.
//
//  1. Parse each bridge package for this system, and its committed facade.
//  2. Compare the exported names by kind in both directions.
//  3. Build the manifest from the facade's imports and compare it with the
//     committed one.
//  4. Require as many facades as bridges.
//
// @evidence contracts/testing.md#behavioral-verification Reads the committed bridge and facade trees and calls the production bridge discovery and manifest writer over them.
// @evidence contracts/testing.md#independent-expectations The bridge sources state the names; no generated output is recorded.
// @evidence contracts/testing.md#distinguishing-cases A missing name, a left-over name, a changed kind, a changed import and a facade without a bridge each fail with their own message.
// @evidence contracts/testing.md#execution-ownership In-process tools/gen_facade unit that parses source files; it loads no package and starts no process.
func TestCommittedFacadesExportWhatTheirBridgesDo(t *testing.T) {
  bridgeRoot, facadeRoot := filepath.Join("..", "..", "bridge"), filepath.Join("..", "..", "shim")
  rels, err := discoverBridges(bridgeRoot)
  if err != nil {
    t.Fatal(err)
  }
  committed := map[string]bool{}
  for _, rel := range rels {
    bridge, _ := exportedKinds(t, filepath.Join(bridgeRoot, filepath.FromSlash(rel)))
    directory := filepath.Join(facadeRoot, filepath.FromSlash(rel))
    facade, imports := exportedKinds(t, directory)
    for _, name := range slices.Sorted(maps.Keys(bridge)) {
      // A function whose signature no facade can spell is held by a variable.
      if kind := facade[name]; kind != bridge[name] && !(kind == token.VAR && bridge[name] == token.FUNC) {
        t.Errorf("%s: the bridge exports %s %s, the facade has kind %q; run gen_facade", rel, bridge[name], name, kind)
      }
    }
    for _, name := range slices.Sorted(maps.Keys(facade)) {
      if _, ok := bridge[name]; !ok {
        t.Errorf("%s: the facade exports %s, the bridge does not; run gen_facade", rel, name)
      }
    }
    manifest := filepath.Join(directory, "go.mod")
    committed[manifest] = true
    current, err := os.ReadFile(manifest)
    if err != nil {
      t.Fatal(err)
    }
    want, err := facadeManifest(manifest, rel, bridgeRoot, imports)
    if err != nil {
      t.Fatal(err)
    }
    if normalized := bytes.ReplaceAll(current, []byte("\r\n"), []byte("\n")); !bytes.Equal(normalized, want) {
      t.Errorf("%s: go.mod does not match the facade's imports; run gen_facade", rel)
    }
  }
  orphans, err := staleFacades(facadeRoot, nil)
  if err != nil {
    t.Fatal(err)
  }
  for _, file := range orphans {
    if manifest := filepath.Join(filepath.Dir(file), "go.mod"); !committed[manifest] {
      t.Errorf("%s has no bridge", file)
    }
  }
}

// exportedKinds parses the package in directory as this system builds it and
// returns its exported names with their kinds, and the bridges it imports.
func exportedKinds(t *testing.T, directory string) (map[string]token.Token, []string) {
  t.Helper()
  entries, err := os.ReadDir(directory)
  if err != nil {
    t.Fatal(err)
  }
  kinds, bridges := map[string]token.Token{}, map[string]bool{}
  add := func(name *ast.Ident, kind token.Token) {
    if name.IsExported() {
      kinds[name.Name] = kind
    }
  }
  for _, entry := range entries {
    name := entry.Name()
    if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
      continue
    }
    if built, err := build.Default.MatchFile(directory, name); err != nil || !built {
      if err != nil {
        t.Fatal(err)
      }
      continue
    }
    file, err := parser.ParseFile(token.NewFileSet(), filepath.Join(directory, name), nil, parser.SkipObjectResolution)
    if err != nil {
      t.Fatal(err)
    }
    for _, imported := range file.Imports {
      if path, err := strconv.Unquote(imported.Path.Value); err == nil && strings.HasPrefix(path, bridgePrefix) {
        bridges[path] = true
      }
    }
    for _, declaration := range file.Decls {
      switch declaration := declaration.(type) {
      case *ast.FuncDecl:
        if declaration.Recv == nil {
          add(declaration.Name, token.FUNC)
        }
      case *ast.GenDecl:
        for _, spec := range declaration.Specs {
          switch spec := spec.(type) {
          case *ast.TypeSpec:
            add(spec.Name, token.TYPE)
          case *ast.ValueSpec:
            for _, name := range spec.Names {
              add(name, declaration.Tok)
            }
          }
        }
      }
    }
  }
  return kinds, slices.Sorted(maps.Keys(bridges))
}

// Verifies the facade gate names a changed, a missing and an orphaned facade
// file, and nothing else.
//
// A bridge edit that adds, renames or removes an export changes the documented
// plugin surface. CI runs this rule over the real bridges with `-check`, which
// loads them through the go command; the rule itself needs only files.
//
//  1. Commit one current, one changed and one orphaned facade, and leave one
//     generated file out.
//  2. Require exactly the three files that need the generator, in both
//     directions of the comparison.
//
// @evidence contracts/testing.md#behavioral-verification Calls the function main's -check mode reports from, over authored facade files.
// @evidence contracts/testing.md#independent-expectations The three stale paths follow from the authored contents, not from generated output.
// @evidence contracts/testing.md#distinguishing-cases A current facade and an unrelated file separate a real difference from a gate that reports everything; the orphan fails a gate that only visits its own outputs.
// @evidence contracts/testing.md#execution-ownership In-process tools/gen_facade unit over a temporary directory; the build workflow's `shim:facade:check` owns the load of the real bridges.
func TestStaleFacadesNameEveryDifference(t *testing.T) {
  root := t.TempDir()
  write := func(name, text string) string {
    t.Helper()
    file := filepath.Join(root, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    return file
  }
  current := write("ast/"+outputName, "package ast\n")
  changed := write("vfs/cachedvfs/"+outputName, "package cachedvfs // old\n")
  missing := filepath.Join(root, "vfs", outputName)
  orphan := write("gone/go.mod", "module gone\n")
  write("ast/go.sum", "unrelated\n")

  stale, err := staleFacades(root, []facadeOutput{
    {path: current, source: []byte("package ast\n")},
    {path: changed, source: []byte("package cachedvfs\n")},
    {path: missing, source: []byte("package vfs\n")},
  })
  if err != nil {
    t.Fatal(err)
  }
  if want := []string{changed, missing, orphan}; !slices.Equal(stale, want) {
    t.Fatalf("stale facades = %v, want %v", stale, want)
  }
}
