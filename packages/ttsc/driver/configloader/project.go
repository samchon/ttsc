package configloader

import (
  "encoding/json"
  "maps"
  "path/filepath"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver/packagemanifest"
)

// LenientChecks returns the options with which the typed configs of lint and
// strip are checked. A type error stops the run. An untyped parameter and an
// import of plain JavaScript pass.
//
// @evidence contracts/common.md#principled-implementation The options admit what JavaScript leaves open and refuse what contradicts a declared type.
// @evidence contracts/common.md#clear-and-simple-design Both plugins ask one place, so one config is accepted by both or by none.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No option turns the check off.
// @evidence contracts/common.md#meaningful-documentation The comment states what is refused and what passes.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The options name no path.
// @evidenceExclude contracts/performance.md#efficient-algorithms The value is a fixed table.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The value is a fixed table.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns its copy.
func LenientChecks() map[string]any {
  return map[string]any{"allowJs": true, "checkJs": false, "noImplicitAny": false, "strict": false}
}

// Project returns the tsconfig with which ttsx runs loader, a TypeScript module
// in folder that imports config. Both have to lie on one volume. checks holds the
// compiler options by which the plugin judges the code of its configs.
//
// @evidence contracts/common.md#principled-implementation The settings follow what Node does with the config: its format, its ambient types and its packages.
// @evidence contracts/common.md#clear-and-simple-design Plugins differ in the checks alone and share every other option.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The config's own tsconfig is not extended, because its plugins and checks are not meant for the loader.
// @evidence contracts/common.md#meaningful-documentation The comment states what the project is for, what the caller decides and its one condition.
// @evidence contracts/portability.md#os-neutral-implementation Paths get slashes, and the root directory contains both files on a system with drives.
// @evidence contracts/performance.md#efficient-algorithms Libraries are not checked, and exactly two files are named.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each text names the folder of one loader.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the text.
func Project(loader, config, folder string, checks map[string]any) string {
  options := map[string]any{
    "allowImportingTsExtensions":      true,
    "jsx":                             "preserve",
    "module":                          moduleOption(config),
    "moduleResolution":                "bundler",
    "outDir":                          filepath.ToSlash(filepath.Join(folder, "out")),
    "rewriteRelativeImportExtensions": true,
    "rootDir":                         rootDir(folder),
    "skipLibCheck":                    true,
    "target":                          "ES2022",
    // TypeScript 7 includes an ambient package only where "types" asks for it.
    // Without this a config could name no global of Node (#1068, #1069).
    "types": []string{"*"},
  }
  maps.Copy(options, checks)
  // Strings, booleans and their collections always have a JSON form.
  body, _ := json.MarshalIndent(map[string]any{
    "compilerOptions": options,
    "files":           []string{filepath.ToSlash(loader), filepath.ToSlash(config)},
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
