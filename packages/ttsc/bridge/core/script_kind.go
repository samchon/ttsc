// gen_shims:hand-maintained

package core

import (
  innercore "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// EnsureScriptKindFromFileName selects the parser mode for a rooted file name.
// An unknown extension selects TypeScript, as in the compiler host.
//
// @evidence contracts/common.md#principled-implementation The compiler decides the kind and its fallback.
// @evidence contracts/common.md#clear-and-simple-design One call accepts the compiler's rooted name.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The bridge keeps no extension table.
// @evidence contracts/common.md#meaningful-documentation The summary identifies the fallback for an unrecognized name.
// @evidence contracts/performance.md#efficient-algorithms Only the upstream extension lookup inspects the path.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This stateless query has no shared preparation.
// @evidence contracts/performance.md#bound-retention-and-release-resources The result is a scalar. No filename is retained.
// @evidence contracts/portability.md#os-neutral-implementation The supplied rooted path goes directly to the compiler without a native filesystem query.
func EnsureScriptKindFromFileName(fileName tspath.RootedFilePath) ScriptKind {
  return innercore.EnsureScriptKindFromFileName(fileName)
}
