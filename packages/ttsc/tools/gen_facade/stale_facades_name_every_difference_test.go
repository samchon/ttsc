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

// Verifies that each facade exports its bridge's names, preserves released
// function variables and requires exactly the bridges it imports.
//
// Calls still compile if a function replaces a variable. Plugins taking its
// address or assigning to it then fail to compile (#3504).
//
//  1. Parse each bridge and its committed facade for this system.
//  2. Check released variables and compare exports in both directions.
//  3. Compare each manifest with the requirements from the facade's imports.
//  4. Check for missing release packages and orphaned facades.
//
// @evidence contracts/testing.md#behavioral-verification Calls production bridge discovery and manifest generation and checks the declarations in the committed facade sources.
// @evidence contracts/testing.md#independent-expectations The bridges supply current names. The v0.41.2 shim/*/facade_gen.go declarations marked "holds the bridge function" supply the required variables independently of the generator.
// @evidence contracts/testing.md#distinguishing-cases Detects missing, extra and changed exports, changed imports and orphaned facades. Removing a variable from both trees or dropping its whole package also fails. TestReleasedFunctionVariables checks the values.
// @evidence contracts/testing.md#execution-ownership This tools/gen_facade Go unit parses the files for the current platform without loading a compiler package or starting a process.
func TestCommittedFacadesExportWhatTheirBridgesDo(t *testing.T) {
  bridgeRoot, facadeRoot := filepath.Join("..", "..", "bridge"), filepath.Join("..", "..", "shim")
  rels, err := discoverBridges(bridgeRoot)
  if err != nil {
    t.Fatal(err)
  }
  released := map[string][]string{
    "compiler": {
      "GetOutputPathsFor",
      "NewCachedFSCompilerHost",
      "NewCompilerHost",
      "OutputPathsFor",
      "ResolveModuleName",
      "SourceFileForResolvedModule",
    },
    "scanner": {
      "ComputePositionOfLineAndUTF16Character",
      "GetECMALineAndUTF16CharacterOfPosition",
      "GetECMAPositionOfLineAndUTF16Character",
      "IsIdentifierPartEx",
      "IsIdentifierText",
    },
    "tsoptions": {
      "CommandLineRawOptions",
      "CreateDiagnosticAtReferenceSyntax",
      "CreateDiagnosticForNodeInSourceFile",
      "CreateDiagnosticForNodeInSourceFileOrCompilerDiagnostic",
      "GetContentMapperDiagnosticLocation",
      "GetContentMapperOptionDiagnosticLocation",
      "GetParsedCommandLineOfConfigFile",
      "GetParsedCommandLineOfConfigFilePath",
      "NewParsedCommandLine",
      "ParseBuildOptions",
      "ParseJsonSourceFileConfigFileContent",
      "ParseTypeAcquisition",
      "TargetToLibMap",
      "UnmarshalRawCompilerOptions",
    },
  }
  committed := map[string]bool{}
  for _, rel := range rels {
    bridge, _ := exportedKinds(t, filepath.Join(bridgeRoot, filepath.FromSlash(rel)))
    directory := filepath.Join(facadeRoot, filepath.FromSlash(rel))
    facade, imports := exportedKinds(t, directory)
    for _, name := range released[rel] {
      if kind, ok := facade[name]; !ok {
        t.Errorf("facade is missing the v0.41.2 variable %s.%s", rel, name)
      } else if kind != token.VAR {
        t.Errorf("%s.%s must remain a variable from v0.41.2, got %s", rel, name, kind)
      }
    }
    delete(released, rel)
    for _, name := range slices.Sorted(maps.Keys(bridge)) {
      // Released variables and functions with private types use var.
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
  for _, rel := range slices.Sorted(maps.Keys(released)) {
    t.Errorf("missing bridge for the v0.41.2 function variables in %s", rel)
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
