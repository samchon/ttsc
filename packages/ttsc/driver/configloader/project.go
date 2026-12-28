package configloader

import (
  "encoding/json"
  "path/filepath"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver/packagemanifest"
)

// Project returns the tsconfig with which ttsx runs loader, a TypeScript module
// in folder that imports config. Both have to lie on one volume.
//
// The loader reads data out of a config and does not judge its code, so no type
// is checked and JavaScript is admitted. No choice of checks accepts every
// config: strict ones refuse an untyped parameter, and without them a falsy test
// narrows no union. A syntax error is still refused. The types of a config are
// the matter of its editor and of a project that includes it.
//
// @evidence contracts/common.md#principled-implementation The settings follow what Node does with the config: its format, its packages, and no judgement of types.
// @evidence contracts/common.md#clear-and-simple-design One project serves the typed configs of every plugin, so one config is accepted by all or by none.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The config's own tsconfig is not extended, because its plugins and checks are not meant for the loader.
// @evidence contracts/common.md#meaningful-documentation The comment states what the project is for, what it refuses, who checks the types and its one condition.
// @evidence contracts/portability.md#os-neutral-implementation Paths get slashes, and the root directory contains both files on a system with drives.
// @evidence contracts/performance.md#efficient-algorithms Nothing is checked, and exactly two files are named.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each text names the folder of one loader.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the text.
func Project(loader, config, folder string) string {
  // Strings, booleans and their collections always have a JSON form.
  body, _ := json.MarshalIndent(map[string]any{
    "compilerOptions": map[string]any{
      "allowImportingTsExtensions":      true,
      "allowJs":                         true,
      "jsx":                             "preserve",
      "module":                          moduleOption(config),
      "moduleResolution":                "bundler",
      "noCheck":                         true,
      "outDir":                          filepath.ToSlash(filepath.Join(folder, "out")),
      "rewriteRelativeImportExtensions": true,
      "rootDir":                         rootDir(folder),
      "skipLibCheck":                    true,
      "target":                          "ES2022",
      // TypeScript 7 includes an ambient package only where "types" asks for it.
      // Without this a config could name no global of Node (#1068, #1069).
      "types": []string{"*"},
    },
    "files": []string{filepath.ToSlash(loader), filepath.ToSlash(config)},
  }, "", "  ")
  return string(body)
}

// moduleOption returns the "module" option for a config: the format that Node
// gives the file.
//
// Node reads the "type" of the nearest `package.json` above an ambiguous
// extension. One answer for all made `__dirname` fail in a CommonJS package
// (#1068, #1069). `.cts` and `.mts` decide by themselves, so they get the option
// for modules, which the compiler overrides by the extension.
func moduleOption(config string) string {
  switch strings.ToLower(filepath.Ext(config)) {
  case ".ts", ".tsx", ".js":
    if packagemanifest.NearestType(config) == "commonjs" {
      return "CommonJS"
    }
  }
  return "ESNext"
}

// rootDir returns the root of the volume that holds folder, with slashes. The
// compiler refuses an input outside "rootDir" with TS6059, and "/" contains no
// path with a drive letter (#299, #304).
func rootDir(folder string) string {
  return filepath.ToSlash(filepath.VolumeName(folder) + string(filepath.Separator))
}

// Failure returns the reason that a loader gave for its end, or "" when output
// holds none.
//
// The stack goes to the standard error while the program runs. The reason is a
// fact about the user's config, so it comes back as data and stands in the error
// of the caller. Any other output leaves the exit status to speak for itself.
//
// @evidence contracts/common.md#principled-implementation Only the envelope that a loader writes counts as a reason.
// @evidence contracts/common.md#clear-and-simple-design One text answers, and an empty one means that there is no reason.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Text beside the envelope is not quoted as if the loader had named it.
// @evidence contracts/common.md#meaningful-documentation The comment states what travels here and what does not.
// @evidenceExclude contracts/portability.md#os-neutral-implementation JSON has one form on every system.
// @evidence contracts/performance.md#efficient-algorithms One pass over the output.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each output is read once, after a failure.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the short reason leaves the call.
func Failure(output []byte) string {
  var envelope struct {
    Message string `json:"__ttscLoaderError"`
  }
  if json.Unmarshal(output, &envelope) != nil {
    return ""
  }
  return strings.TrimSpace(envelope.Message)
}
