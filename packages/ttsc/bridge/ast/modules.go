// gen_shims:hand-maintained

package ast

import (
  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// GetImpliedNodeFormatForEmitWorker selects the emit format from the rooted
// file path, module kind and source metadata.
//
// @evidence contracts/common.md#principled-implementation The compiler applies its module and extension rules to the supplied metadata.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetImpliedNodeFormatForEmitWorker.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetImpliedNodeFormatForEmitWorker in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The compiler receives a rooted path value without a native lookup.
func GetImpliedNodeFormatForEmitWorker(fileName tspath.RootedFilePath, emitModuleKind core.ModuleKind, sourceFileMetaData SourceFileMetaData) core.ResolutionMode {
  return innerast.GetImpliedNodeFormatForEmitWorker(fileName, emitModuleKind, sourceFileMetaData)
}

// GetExternalModuleName reads the module name from an import, export, module
// declaration, import type or call. Other kinds can panic.
//
// @evidence contracts/common.md#principled-implementation The compiler selects the appropriate specifier or nil.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.GetExternalModuleName.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes GetExternalModuleName in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func GetExternalModuleName(node *Node) *Expression {
  return innerast.GetExternalModuleName(node)
}

// IsExternalModuleIndicator reports whether a top-level statement marks its
// file as a module.
//
// @evidence contracts/common.md#principled-implementation The compiler checks syntax and export modifiers.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.IsExternalModuleIndicator.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes IsExternalModuleIndicator in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func IsExternalModuleIndicator(node *Statement) bool {
  return innerast.IsExternalModuleIndicator(node)
}

// SetImportsOfSourceFile replaces the file's import slice. The compiler
// retains that slice.
//
// @evidence contracts/common.md#principled-implementation The file receives the exact slice supplied by the caller.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.SetImportsOfSourceFile.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes SetImportsOfSourceFile in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func SetImportsOfSourceFile(node *SourceFile, imports []*LiteralLikeNode) {
  innerast.SetImportsOfSourceFile(node, imports)
}

// TryGetImportFromModuleSpecifier looks up the import or export containing a
// parent-linked module specifier.
//
// @evidence contracts/common.md#principled-implementation The compiler examines the containing syntax.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.TryGetImportFromModuleSpecifier.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes TryGetImportFromModuleSpecifier in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func TryGetImportFromModuleSpecifier(node *StringLiteralLike) *Node {
  return innerast.TryGetImportFromModuleSpecifier(node)
}

// ForEachDynamicImportOrRequireCall visits dynamic imports and JavaScript
// require calls. The flags include type imports and restrict call arguments
// to literals. Returning true from the callback stops the walk and reports true.
//
// @evidence contracts/common.md#principled-implementation The compiler owns filtering, traversal order and early termination.
// @evidence contracts/common.md#clear-and-simple-design The bridge forwards the original arguments to innerast.ForEachDynamicImportOrRequireCall.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller uses the same upstream operation.
// @evidence contracts/common.md#meaningful-documentation The summary describes ForEachDynamicImportOrRequireCall in compiler terms.
// @evidence contracts/performance.md#efficient-algorithms One direct call adds no traversal or conversion.
// @evidence contracts/performance.md#reuse-equivalent-work The bridge leaves reuse and side effects to the compiler.
// @evidence contracts/performance.md#bound-retention-and-release-resources The bridge keeps no references after the call.
// @evidenceExclude contracts/portability.md#os-neutral-implementation This call has no native filesystem or process boundary.
func ForEachDynamicImportOrRequireCall(file *SourceFile, includeTypeSpaceImports bool, requireStringLiteralLikeArgument bool, cb func(node *Node, argument *Expression) bool) bool {
  return innerast.ForEachDynamicImportOrRequireCall(file, includeTypeSpaceImports, requireStringLiteralLikeArgument, cb)
}
