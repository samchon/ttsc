// gen_shims:hand-maintained

package diagnosticwriter

import inner "github.com/microsoft/TypeScript/tsc/internal/diagnosticwriter"

// FileLike supplies the file name, text and line map used to print a
// diagnostic location. A diagnostic without a source can return nil.
//
// @evidence contracts/common.md#principled-implementation The alias names the upstream return type of Diagnostic.File.
// @evidence contracts/common.md#clear-and-simple-design Compiler and lint diagnostics share one source interface.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The formatter receives the original file and line map.
// @evidence contracts/common.md#meaningful-documentation The summary describes the source data and the absent case.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The alias performs no path or disk operations.
// @evidenceExclude contracts/performance.md#efficient-algorithms No conversion runs.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The declaration prepares no state.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The alias retains no file.
type FileLike = inner.FileLike
