package banner_test

import (
  "encoding/json"
  "path/filepath"
  "reflect"
  "strings"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestTypeScriptConfigLoaderTsconfig verifies the tsconfig a TypeScript
// banner.config is compiled with.
//
// The config is a Node module, so the nearest package.json decides the format of
// an ambiguous extension, even one that declares no "type" or does not parse
// (#1069). An explicit .cts or .mts decides for itself later. The compiler
// rejects an input outside rootDir with TS6059, and "/" contains no
// drive-letter path, so rootDir is the volume root (#299, #304). Without the
// wildcard in "types", TypeScript 7 includes no ambient package at all.
//
// 1. Write package scopes that agree with and override their ancestors.
// 2. Generate the tsconfig for one config per scope and extension.
// 3. Compare the module kind, the ambient types, the two files and the root above them.
//
// @evidence contracts/testing.md#behavioral-verification For nine configs the generated JSON names CommonJS or ESNext, the types ["*"], exactly the loader and the config as files, and a slash-terminated rootDir both files start with.
// @evidence contracts/testing.md#independent-expectations Node's rule fixes every module kind: the first manifest above the file bounds the scope, "type": "module" means ESM, and anything else means CommonJS. The two file paths are authored.
// @evidence contracts/testing.md#distinguishing-cases Nested manifests override in both directions, a directory without a manifest defers to its package, and a malformed manifest still ends the search. The .ts, .js, .cts and .mts rows separate extension from scope.
// @evidence contracts/testing.md#execution-ownership The generator runs in the Go test process over ordinary manifests. The JSON is decoded, not compiled.
func TestTypeScriptConfigLoaderTsconfig(t *testing.T) {
  root := t.TempDir()
  for name, manifest := range map[string]string{
    "cjs":                 `{"name":"cjs"}`,
    "cjs/declared-module": `{"name":"declared","type":"module"}`,
    "esm":                 `{"name":"esm","type":"module"}`,
    "esm/nested":          `{"name":"nested"}`,
    "esm/unparseable":     `{"name":`,
  } {
    shared.WriteFile(t, filepath.Join(root, filepath.FromSlash(name), "package.json"), manifest)
  }
  directory := t.TempDir()
  loader := filepath.Join(directory, "loader.mts")
  for name, module := range map[string]string{
    "cjs/banner.config.ts":                 "CommonJS",
    "esm/banner.config.ts":                 "ESNext",
    "esm/nested/banner.config.ts":          "CommonJS",
    "cjs/declared-module/banner.config.ts": "ESNext",
    "esm/unparseable/banner.config.ts":     "CommonJS",
    "esm/deep/banner.config.ts":            "ESNext",
    "esm/banner.config.cts":                "ESNext",
    "cjs/banner.config.mts":                "ESNext",
    "cjs/banner.config.js":                 "CommonJS",
  } {
    config := filepath.Join(root, filepath.FromSlash(name))
    var parsed struct {
      CompilerOptions struct {
        Module  string   `json:"module"`
        RootDir string   `json:"rootDir"`
        Types   []string `json:"types"`
      } `json:"compilerOptions"`
      Files []string `json:"files"`
    }
    if err := json.Unmarshal([]byte(shared.BannerTypeScriptConfigLoaderTsconfig(loader, config, directory)), &parsed); err != nil {
      t.Fatalf("%s: %v", name, err)
    }
    if parsed.CompilerOptions.Module != module {
      t.Errorf("%s: module = %q, want %q", name, parsed.CompilerOptions.Module, module)
    }
    if !reflect.DeepEqual(parsed.CompilerOptions.Types, []string{"*"}) {
      t.Errorf(`%s: types = %#v, want ["*"]`, name, parsed.CompilerOptions.Types)
    }
    if want := []string{filepath.ToSlash(loader), filepath.ToSlash(config)}; !reflect.DeepEqual(parsed.Files, want) {
      t.Errorf("%s: files = %#v, want %#v", name, parsed.Files, want)
    }
    rootDir := parsed.CompilerOptions.RootDir
    for _, file := range parsed.Files {
      if !strings.HasSuffix(rootDir, "/") || !strings.HasPrefix(file, rootDir) {
        t.Errorf("%s: rootDir %q does not contain %q", name, rootDir, file)
      }
    }
  }
}
