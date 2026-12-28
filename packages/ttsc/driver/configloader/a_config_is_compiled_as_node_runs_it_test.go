package configloader

import (
  "encoding/json"
  "path/filepath"
  "reflect"
  "testing"
)

// TestAConfigIsCompiledAsNodeRunsIt verifies the project with which a typed
// config is compiled.
//
// Node decides the format of an ambiguous extension by the nearest manifest, also
// by one without a "type" or one that does not parse. One format for all made
// `__dirname` fail in a CommonJS package (#1068, #1069). The compiler refuses a
// file outside "rootDir" (#299, #304), and names no global of Node without
// "types".
//
//  1. Write packages that agree with the package around them and that differ.
//  2. Ask for the project of one config for each package and extension, with two
//     checks that a plugin chose.
//  3. Compare the whole project, in which only the format and the config change.
//
// @evidence contracts/testing.md#behavioral-verification The text that the compiler reads is decoded and compared as a whole, so an option more is seen as well as one less.
// @evidence contracts/testing.md#independent-expectations Node's documentation gives each format, and the options are written out.
// @evidence contracts/testing.md#distinguishing-cases Inner packages change the format in both directions. A folder without a manifest, a broken manifest and the extensions that decide by themselves differ from them in one property.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary manifests. TestTheChecksOfAPluginJudgeItsConfigs compiles the project.
func TestAConfigIsCompiledAsNodeRunsIt(t *testing.T) {
  root, folder := t.TempDir(), t.TempDir()
  for name, manifest := range map[string]string{
    "cjs":        `{"name":"cjs"}`,
    "cjs/module": `{"name":"module","type":"module"}`,
    "esm":        `{"name":"esm","type":"module"}`,
    "esm/nested": `{"name":"nested"}`,
    "esm/broken": `{"name":`,
  } {
    writeFile(t, filepath.Join(root, filepath.FromSlash(name), "package.json"), manifest)
  }
  loader := filepath.Join(folder, "loader.mts")
  for name, module := range map[string]string{
    "cjs/lint.config.ts":        "CommonJS",
    "cjs/lint.config.js":        "CommonJS",
    "cjs/lint.config.mts":       "ESNext",
    "cjs/module/lint.config.ts": "ESNext",
    "esm/lint.config.ts":        "ESNext",
    "esm/lint.config.cts":       "ESNext",
    "esm/nested/lint.config.ts": "CommonJS",
    "esm/broken/lint.config.ts": "CommonJS",
    "esm/folder/lint.config.ts": "ESNext",
  } {
    config := filepath.Join(root, filepath.FromSlash(name))
    var got map[string]any
    if err := json.Unmarshal([]byte(Project(loader, config, folder, map[string]any{"strict": false, "checkJs": true})), &got); err != nil {
      t.Errorf("%s: %v", name, err)
      continue
    }
    want := map[string]any{
      "compilerOptions": map[string]any{
        "allowImportingTsExtensions":      true,
        "checkJs":                         true,
        "jsx":                             "preserve",
        "module":                          module,
        "moduleResolution":                "bundler",
        "outDir":                          filepath.ToSlash(folder) + "/out",
        "rewriteRelativeImportExtensions": true,
        "rootDir":                         filepath.ToSlash(filepath.VolumeName(folder)) + "/",
        "skipLibCheck":                    true,
        "strict":                          false,
        "target":                          "ES2022",
        "types":                           []any{"*"},
      },
      "files": []any{filepath.ToSlash(loader), filepath.ToSlash(config)},
    }
    if !reflect.DeepEqual(got, want) {
      t.Errorf("%s: the project is %v, want %v", name, got, want)
    }
  }
}

// TestOnlyTheEnvelopeIsAReason verifies which output of a loader names the reason
// of its end.
//
// A loader can end while it writes, or a config can print. Such a text would
// stand in the error as if it explained the failure.
//
//  1. Read a complete envelope, and outputs that hold none.
//  2. Compare the reason.
//
// @evidence contracts/testing.md#behavioral-verification The text that the caller puts into its error is compared.
// @evidence contracts/testing.md#independent-expectations The envelope is written as the loader programs write it.
// @evidence contracts/testing.md#distinguishing-cases A reason with spaces around it stands beside a wrong type, a cut envelope, a value, a plain text and no output.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over bytes.
func TestOnlyTheEnvelopeIsAReason(t *testing.T) {
  for output, want := range map[string]string{
    `{"__ttscLoaderError":" extends cycle detected \n"}`: "extends cycle detected",
    `{"__ttscLoaderError":7}`:                            "",
    `{"__ttscLoaderErr`:                                  "",
    `{"value":{"text":"ok"}}`:                            "",
    `Error: a message of the config`:                     "",
    ``:                                                   "",
  } {
    if got := Failure([]byte(output)); got != want {
      t.Errorf("%q: the reason is %q, want %q", output, got, want)
    }
  }
}
