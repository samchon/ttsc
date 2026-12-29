// Package importnames knows which file names TypeScript tries for the path that
// an import writes. It asks no filesystem, so each caller looks for the names in
// its own way.
//
// Extensions are compared as written, as TypeScript compares them: "main.JS" is
// no JavaScript name.
package importnames

import (
  "path"
  "strings"
)

// TypeScriptExtensions are the endings of TypeScript files that an import may
// leave out, in the order in which they are tried. A source comes before the
// declaration file that would describe it.
var TypeScriptExtensions = [...]string{".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts"}

// emittedFrom names the TypeScript files that compile to a file with each
// JavaScript extension, or describe one, in the order TypeScript tries them.
var emittedFrom = map[string][]string{
  ".js":  {".ts", ".tsx", ".d.ts"},
  ".jsx": {".tsx", ".ts", ".d.ts"},
  ".mjs": {".mts", ".d.mts"},
  ".cjs": {".cts", ".d.cts"},
}

// writtenAs names the JavaScript files that a JavaScript extension stands for,
// in the order TypeScript tries them.
var writtenAs = map[string][]string{
  ".js":  {".js", ".jsx"},
  ".jsx": {".jsx", ".js"},
  ".mjs": {".mjs"},
  ".cjs": {".cjs"},
}

// TypeScriptSources returns the TypeScript files that a path with a JavaScript
// extension stands for, in the order in which they are tried. The path itself is
// not among them, and one with another ending stands for nothing else. Slashes
// and backslashes may both part the folders.
//
// Under `nodenext` a TypeScript source must spell its sibling as `./x.js`. The
// search does not end with these names: `chart.js` may also be a file, a folder
// or the front of `chart.js.ts`.
//
// @evidence contracts/common.md#principled-implementation The order is that of the compiler's own resolver, which replaces the extension before it asks for the path as written.
// @evidence contracts/common.md#clear-and-simple-design The boundary rules and the Evidence loader ask one table.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Only the four JavaScript extensions are replaced, so a dotted name such as `user.service` keeps its meaning.
// @evidence contracts/common.md#meaningful-documentation The comment says what is left out and why the search goes on.
// @evidence contracts/portability.md#os-neutral-implementation The ending is what follows the last dot, so a native and a compiler path answer alike.
// @evidence contracts/performance.md#efficient-algorithms One lookup by the extension and at most three short strings.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each caller keeps the file it found, not the names.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing outlives the answer.
func TypeScriptSources(file string) []string {
  return replaceExtension(file, emittedFrom)
}

// JavaScriptSources returns the JavaScript files that a path with a JavaScript
// extension stands for, the path itself first. TypeScript tries them after
// TypeScriptSources in a project that takes JavaScript.
//
// @evidence contracts/common.md#principled-implementation The compiler's resolver tries `.js` and `.jsx` for each other, and `.mjs` and `.cjs` alone.
// @evidence contracts/common.md#clear-and-simple-design The name is replaced as in TypeScriptSources, by another table.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Whether a project takes JavaScript stays a decision of the caller.
// @evidence contracts/common.md#meaningful-documentation The comment states the place of these names in the search.
// @evidence contracts/portability.md#os-neutral-implementation The ending is what follows the last dot, so a native and a compiler path answer alike.
// @evidence contracts/performance.md#efficient-algorithms One lookup by the extension and at most two short strings.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each caller keeps the file it found, not the names.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing outlives the answer.
func JavaScriptSources(file string) []string {
  return replaceExtension(file, writtenAs)
}

func replaceExtension(file string, extensions map[string][]string) []string {
  extension := path.Ext(file)
  sources := extensions[extension]
  if len(sources) == 0 {
    return nil
  }
  stem, names := strings.TrimSuffix(file, extension), make([]string, len(sources))
  for index, source := range sources {
    names[index] = stem + source
  }
  return names
}
