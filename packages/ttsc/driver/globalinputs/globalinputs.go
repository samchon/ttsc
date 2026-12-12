// Package globalinputs identifies type inputs that consumers can use without
// importing their provider.
package globalinputs

import (
  "slices"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/compiler"
)

// Provides reports whether a file contributes globals, including UMD exports.
//
// @evidence contracts/common.md#principled-implementation The compiler classifies scripts and global augmentations. A UMD module also exposes a namespace to scripts.
// @evidence contracts/common.md#clear-and-simple-design Both graph producers and incremental lint need the same provider test.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Uses the compiler's bound source and parsed declaration kinds.
// @evidence contracts/common.md#meaningful-documentation The predicate names the additional global declaration form.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Reads compiler nodes only.
// @evidence contracts/performance.md#efficient-algorithms After compiler binding, scan at most the top-level statements of a declaration file.
// @evidence contracts/performance.md#reuse-equivalent-work The compiler owns binding and the caller owns the generation's provider set.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Holds no state.
func Provides(file *ast.SourceFile) bool {
  return contributes(file, false)
}

// AffectsProgramWideTypes also includes module augmentations and ambient
// modules. Their merged types can change without an import from a consumer
// to the declaration that changed.
//
// @evidence contracts/common.md#principled-implementation Check both bound augmentations and top-level string-named modules in addition to global providers.
// @evidence contracts/common.md#clear-and-simple-design Incremental analyzers share this conservative invalidation boundary. The reference graph retains its narrower global scope.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Classification uses bound compiler sources.
// @evidence contracts/common.md#meaningful-documentation The predicate describes which declaration merges require invalidation.
// @evidenceExclude contracts/portability.md#os-neutral-implementation No native path or process operation.
// @evidence contracts/performance.md#efficient-algorithms After binding, scan top-level statements at most once.
// @evidence contracts/performance.md#reuse-equivalent-work Callers can store the result with the source identity.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no source.
func AffectsProgramWideTypes(file *ast.SourceFile) bool {
  return contributes(file, true)
}

func contributes(file *ast.SourceFile, includeModules bool) bool {
  if compiler.FileAffectsGlobalScope(file) || (includeModules && len(file.ModuleAugmentations) != 0) {
    return true
  }
  if (includeModules || file.IsDeclarationFile) && file.Statements != nil {
    for _, statement := range file.Statements.Nodes {
      if statement.Kind == ast.KindNamespaceExportDeclaration {
        return true
      }
      if includeModules && statement.Kind == ast.KindModuleDeclaration {
        if name := statement.Name(); name != nil && name.Kind == ast.KindStringLiteral {
          return true
        }
      }
    }
  }
  return false
}

// Closure extends unique provider keys with their transitive type inputs.
// It reuses the caller's slice and sorts the result for publication.
//
// @evidence contracts/common.md#principled-implementation Each reached file can supply a global's type. Visit its references once, including across cycles.
// @evidence contracts/common.md#clear-and-simple-design The two graph producers supply their existing direct edges and provider keys.
// @evidence contracts/common.md#prohibited-implementation-shortcuts All edges come from the loaded Program.
// @evidence contracts/common.md#meaningful-documentation The caller supplies distinct keys and transfers slice ownership.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Keys are opaque graph identities.
// @evidence contracts/performance.md#efficient-algorithms Visit each reachable edge once and sort only the distinct reached files.
// @evidence contracts/performance.md#reuse-equivalent-work The result slice doubles as the work queue shared by all providers.
// @evidence contracts/performance.md#bound-retention-and-release-resources The local set holds one entry per reached file until return.
func Closure(files []string, edges map[string][]string) []string {
  seen := make(map[string]bool, len(files))
  for _, file := range files {
    seen[file] = true
  }
  for i := 0; i < len(files); i++ {
    for _, target := range edges[files[i]] {
      if !seen[target] {
        seen[target] = true
        files = append(files, target)
      }
    }
  }
  slices.Sort(files)
  return files
}
