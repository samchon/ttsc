package banner_test

import (
  "encoding/json"
  "path/filepath"
  "reflect"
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
// wildcard in "types", TypeScript 7 includes no ambient package at all. The checks
// are lenient, because a strict one refuses a config that lint and strip load.
//
// 1. Write package scopes that agree with and override their ancestors.
// 2. Generate the tsconfig for one config per scope and extension.
// 3. Compare the whole object, in which only the module kind and the config differ by row.
//
// @evidence contracts/testing.md#behavioral-verification For nine configs the generated JSON equals one literal object: every compiler option with its value, no further option, CommonJS or ESNext as the module, and exactly the loader and the config as files.
// @evidence contracts/testing.md#independent-expectations Node's rule fixes every module kind: the first manifest above the file bounds the scope, "type": "module" means ESM, and anything else means CommonJS. The options are written out here, the two file paths are authored, and rootDir is the volume of the loader directory with a slash.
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
    var parsed map[string]any
    if err := json.Unmarshal([]byte(shared.BannerTypeScriptConfigLoaderTsconfig(loader, config, directory)), &parsed); err != nil {
      t.Fatalf("%s: %v", name, err)
    }
    want := map[string]any{
      "compilerOptions": map[string]any{
        "allowImportingTsExtensions":      true,
        "allowJs":                         true,
        "checkJs":                         false,
        "jsx":                             "preserve",
        "module":                          module,
        "moduleResolution":                "bundler",
        "noImplicitAny":                   false,
        "outDir":                          filepath.ToSlash(directory) + "/out",
        "rewriteRelativeImportExtensions": true,
        "rootDir":                         filepath.ToSlash(filepath.VolumeName(directory)) + "/",
        "skipLibCheck":                    true,
        "strict":                          false,
        "target":                          "ES2022",
        "types":                           []any{"*"},
      },
      "files": []any{filepath.ToSlash(loader), filepath.ToSlash(config)},
    }
    if !reflect.DeepEqual(parsed, want) {
      t.Errorf("%s: tsconfig = %v, want %v", name, parsed, want)
    }
  }
}
